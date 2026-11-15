// Four stable transceivers avoid renegotiating when a camera or screen is toggled.
// Media stays in the browser; the server only relays short-lived SDP/ICE messages.
export type MediaSlot = 'microphone' | 'camera' | 'screen' | 'screenAudio';
const slots: MediaSlot[] = ['microphone', 'camera', 'screen', 'screenAudio'];
export type PeerMedia = {
  id: string;
  client: string;
  camera: MediaStream;
  screen: MediaStream;
  audio: MediaStream;
  connection: RTCPeerConnectionState;
  receivedBytes: number;
  receivedFrames: number;
};
export type WireSignal = {
  description?: RTCSessionDescriptionInit;
  candidates?: RTCIceCandidateInit[];
};
type Peer = PeerMedia & {
  pc: RTCPeerConnection;
  makingOffer: boolean;
  ignoreOffer: boolean;
  answering: boolean;
  candidates: RTCIceCandidateInit[];
  incoming: Promise<void>;
  outgoing: Promise<void>;
  restart?: ReturnType<typeof setTimeout>;
  batch?: ReturnType<typeof setTimeout>;
  pending: RTCIceCandidateInit[];
};

export class CallMedia {
  peers = new Map<string, Peer>();
  tracks: Record<MediaSlot, MediaStreamTrack | null> = {
    microphone: null,
    camera: null,
    screen: null,
    screenAudio: null,
  };
  closed = false;
  private statsTimer: ReturnType<typeof setInterval>;
  constructor(
    private identity: string,
    private iceServers: RTCIceServer[],
    private send: (id: string, client: string, signal: WireSignal) => Promise<void>,
    private changed: () => void,
    private problem: (message: string) => void,
  ) {
    this.statsTimer = setInterval(() => void this.stats(), 2500);
  }
  private signal(peer: Peer, signal: WireSignal) {
    peer.outgoing = peer.outgoing
      .then(async () => {
        if (!this.closed && this.peers.get(peer.id) === peer)
          await this.send(peer.id, peer.client, signal);
      })
      .catch(() => {
        if (!this.closed) this.problem('Signaling interrupted. Reconnecting…');
      });
    return peer.outgoing;
  }
  ensure(id: string, client: string) {
    let peer = this.peers.get(id);
    if (peer?.client === client) return peer;
    if (peer) this.remove(id);
    const pc = new RTCPeerConnection({ iceServers: this.iceServers, bundlePolicy: 'max-bundle' });
    peer = {
      id,
      client,
      pc,
      camera: new MediaStream(),
      screen: new MediaStream(),
      audio: new MediaStream(),
      connection: 'new',
      receivedBytes: 0,
      receivedFrames: 0,
      makingOffer: false,
      ignoreOffer: false,
      answering: false,
      candidates: [],
      incoming: Promise.resolve(),
      outgoing: Promise.resolve(),
      pending: [],
    };
    const p = peer;
    this.peers.set(id, p);
    // Only the deterministic offerer creates the initial transceivers. If both
    // sides create unassociated transceivers before glare rollback, browsers can
    // retain duplicate m-lines and later replaceTrack targets the wrong sender.
    for (const slot of this.identity < id ? slots : []) {
      const video = slot === 'camera' || slot === 'screen';
      pc.addTransceiver(this.tracks[slot] || (video ? 'video' : 'audio'), {
        direction: 'sendrecv',
        sendEncodings: [
          {
            maxBitrate: video ? (slot === 'screen' ? 1_200_000 : 550_000) : 64_000,
            ...(video ? { maxFramerate: slot === 'screen' ? 15 : 24 } : {}),
          },
        ],
      });
    }
    pc.ontrack = (event) => {
      const index = pc.getTransceivers().indexOf(event.transceiver);
      const stream = index === 1 ? p.camera : index === 2 ? p.screen : p.audio;
      if (!stream.getTracks().some((t) => t.id === event.track.id)) stream.addTrack(event.track);
      event.track.onunmute = this.changed;
      event.track.onmute = this.changed;
      event.track.onended = this.changed;
      this.changed();
    };
    pc.onicecandidate = ({ candidate }) => {
      if (!candidate) return;
      p.pending.push(candidate.toJSON());
      if (!p.batch)
        p.batch = setTimeout(() => {
          p.batch = undefined;
          const candidates = p.pending.splice(0);
          for (let n = 0; n < candidates.length; n += 20)
            void this.signal(p, { candidates: candidates.slice(n, n + 20) });
        }, 50);
    };
    pc.onnegotiationneeded = async () => {
      try {
        p.makingOffer = true;
        await pc.setLocalDescription();
        await this.signal(p, { description: pc.localDescription!.toJSON() });
      } catch {
        if (!this.closed && pc.signalingState !== 'closed')
          this.problem('Negotiating the connection…');
      } finally {
        p.makingOffer = false;
      }
    };
    pc.onconnectionstatechange = () => {
      p.connection = pc.connectionState;
      if (
        p.connection === 'connected' &&
        [...this.peers.values()].every((peer) => peer.connection === 'connected')
      )
        this.problem('');
      clearTimeout(p.restart);
      if (p.connection === 'failed' || p.connection === 'disconnected') {
        if (p.connection === 'failed')
          this.problem(
            'This network may be blocking the call. Retrying… Try another network if it stays disconnected.',
          );
        p.restart = setTimeout(() => {
          if (!this.closed && pc.signalingState !== 'closed') pc.restartIce();
        }, 2000);
      }
      this.changed();
    };
    this.changed();
    return p;
  }
  receive(id: string, client: string, signal: WireSignal) {
    const p = this.ensure(id, client),
      pc = p.pc;
    p.incoming = p.incoming
      .then(async () => {
        if (this.closed || pc.signalingState === 'closed') return;
        if (signal.description) {
          const description = signal.description;
          const ready = !p.makingOffer && (pc.signalingState === 'stable' || p.answering);
          const collision = description.type === 'offer' && !ready;
          p.ignoreOffer = this.identity < id && collision;
          if (p.ignoreOffer) return;
          p.answering = description.type === 'answer';
          try {
            await pc.setRemoteDescription(description);
          } finally {
            p.answering = false;
          }
          for (const candidate of p.candidates.splice(0))
            await pc.addIceCandidate(candidate).catch(() => {});
          if (description.type === 'offer') {
            for (const [index, transceiver] of pc.getTransceivers().entries()) {
              if (!slots[index]) continue;
              transceiver.direction = 'sendrecv';
              await transceiver.sender.replaceTrack(this.tracks[slots[index]]);
            }
            await pc.setLocalDescription();
            await this.signal(p, { description: pc.localDescription!.toJSON() });
          }
        }
        for (const candidate of signal.candidates || []) {
          if (p.ignoreOffer) continue;
          if (!pc.remoteDescription) p.candidates.push(candidate);
          else await pc.addIceCandidate(candidate).catch(() => {});
        }
      })
      .catch(() => {
        if (!this.closed) this.problem('The connection needs a moment. Retrying…');
      });
    return p.incoming;
  }
  async replace(slot: MediaSlot, track: MediaStreamTrack | null) {
    if (this.closed) {
      track?.stop();
      return;
    }
    const old = this.tracks[slot];
    const senders = [...this.peers.values()]
      .filter((p) => p.pc.signalingState !== 'closed')
      .map((p) => p.pc.getTransceivers()[slots.indexOf(slot)]?.sender)
      .filter((s): s is RTCRtpSender => !!s);
    try {
      await Promise.all(senders.map((sender) => sender.replaceTrack(track)));
    } catch (error) {
      await Promise.allSettled(senders.map((sender) => sender.replaceTrack(old)));
      if (old !== track) track?.stop();
      throw error;
    }
    this.tracks[slot] = track;
    if (old !== track) old?.stop();
    this.changed();
  }
  restart() {
    for (const p of this.peers.values()) if (p.pc.signalingState !== 'closed') p.pc.restartIce();
  }
  remove(id: string) {
    const p = this.peers.get(id);
    if (!p) return;
    clearTimeout(p.restart);
    clearTimeout(p.batch);
    p.pc.onconnectionstatechange = null;
    p.pc.close();
    this.peers.delete(id);
    this.changed();
  }
  private async stats() {
    for (const p of this.peers.values()) {
      if (this.closed) return;
      try {
        const report = await p.pc.getStats();
        let bytes = 0,
          frames = 0;
        report.forEach((stat) => {
          if (stat.type === 'inbound-rtp') {
            bytes += stat.bytesReceived || 0;
            frames += stat.framesDecoded || 0;
          }
        });
        p.receivedBytes = bytes;
        p.receivedFrames = frames;
      } catch {
        /* A peer may have left during getStats. */
      }
    }
    if (!this.closed) this.changed();
  }
  close() {
    this.closed = true;
    clearInterval(this.statsTimer);
    for (const id of this.peers.keys()) this.remove(id);
    for (const track of Object.values(this.tracks)) track?.stop();
  }
}
