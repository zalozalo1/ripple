'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { api, API, post, ApiError } from './api';
import type { User } from './types';
import { CallMedia, type PeerMedia, type WireSignal } from './rtc';

export type CallPerson = {
  user_id: string;
  client_id: string | null;
  name: string;
  username: string;
  color: string;
  avatar_id: string | null;
  state: 'invited' | 'joined' | 'declined' | 'left' | 'busy';
  microphone: boolean;
  camera: boolean;
  sharing: boolean;
};
export type Call = {
  id: string;
  conversation_id: string;
  created_by: string;
  kind: 'voice' | 'video';
  created_at: number;
  answered_at: number | null;
  ended_at: number | null;
  end_reason: string | null;
  ring_until: number;
  conversation_kind: 'direct' | 'group';
  conversation_name: string | null;
  max_participants: number;
  participants: CallPerson[];
};
type Snapshot = {
  call: Call;
  cursor: number;
  has_more: boolean;
  signals: { id: number; sender_id: string; sender_client: string; payload: WireSignal }[];
};
type Listing = { calls: Call[]; ice_servers: RTCIceServer[]; relay_enabled: boolean };
const micConstraints = (device?: string): MediaTrackConstraints => ({
  echoCancellation: true,
  noiseSuppression: true,
  autoGainControl: true,
  ...(device && device !== 'default' ? { deviceId: { exact: device } } : {}),
});
const cameraConstraints = (device?: string): MediaTrackConstraints => ({
  width: { ideal: 640, max: 1280 },
  height: { ideal: 360, max: 720 },
  frameRate: { ideal: 24, max: 30 },
  ...(device && device !== 'default' ? { deviceId: { exact: device } } : {}),
});
const friendlyError = (error: unknown) =>
  error instanceof DOMException
    ? error.name === 'NotAllowedError'
      ? 'Permission was denied. Allow microphone/camera access in your browser and try again.'
      : error.name === 'NotFoundError'
        ? 'No matching microphone or camera was found. Check your devices.'
        : error.name === 'NotReadableError'
          ? 'That device is busy. Close other apps using it and try again.'
          : error.message
    : error instanceof Error
      ? error.message
      : 'Could not connect the call. Please try again.';

export function useCalls(user: User) {
  const [call, setCall] = useState<Call | null>(null),
    [incoming, setIncoming] = useState<Call | null>(null);
  const [available, setAvailable] = useState<Call[]>([]),
    [peers, setPeers] = useState<PeerMedia[]>([]);
  const [microphone, setMicrophone] = useState(true),
    [camera, setCamera] = useState(false),
    [sharing, setSharing] = useState(false);
  const [localCamera, setLocalCamera] = useState<MediaStream | null>(null),
    [localScreen, setLocalScreen] = useState<MediaStream | null>(null);
  const [minimized, setMinimized] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  const [notice, setNotice] = useState(''),
    [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [microphoneId, setMicrophoneId] = useState('default'),
    [cameraId, setCameraId] = useState('default'),
    [speakerId, setSpeakerId] = useState('');
  const engine = useRef<CallMedia | null>(null),
    current = useRef<Call | null>(null),
    client = useRef('');
  const ice = useRef<RTCIceServer[]>([{ urls: 'stun:stun.cloudflare.com:3478' }]);
  const cursor = useRef(0),
    running = useRef(false),
    again = useRef(false),
    mounted = useRef(true);
  const refreshRef = useRef<() => Promise<void>>(async () => {}),
    lastNotice = useRef<string | null>(null);
  const userRef = useRef(user);
  userRef.current = user;
  const sound = useRef<AudioContext | null>(null);
  const enumerate = useCallback(async () => {
    if (navigator.mediaDevices) setDevices(await navigator.mediaDevices.enumerateDevices());
  }, []);
  const reset = useCallback((message = '') => {
    current.current = null;
    const old = engine.current;
    engine.current = null;
    old?.close();
    cursor.current = 0;
    if (mounted.current) {
      setCall(null);
      setPeers([]);
      setLocalCamera(null);
      setLocalScreen(null);
      setSharing(false);
      setMinimized(false);
      setNotice(message);
    }
  }, []);
  const refresh = useCallback(async () => {
    if (running.current) {
      again.current = true;
      return;
    }
    running.current = true;
    try {
      do {
        again.current = false;
        const active = current.current;
        if (active && engine.current) {
          const result = await api<Snapshot>(
            `/api/calls/${active.id}/sync?client_id=${client.current}&after=${cursor.current}`,
          );
          if (!mounted.current || current.current?.id !== active.id) continue;
          const own = result.call.participants.find((p) => p.user_id === user.id);
          if (result.call.ended_at || own?.state !== 'joined' || own.client_id !== client.current) {
            reset(
              result.call.answered_at
                ? 'Call ended.'
                : result.call.end_reason === 'declined'
                  ? 'Call declined.'
                  : 'No answer. You can try again later.',
            );
            continue;
          }
          current.current = result.call;
          setCall(result.call);
          const participants = result.call.participants.filter(
            (p) => p.state === 'joined' && p.user_id !== user.id && p.client_id,
          );
          const media = engine.current;
          for (const p of participants) media?.ensure(p.user_id, p.client_id!);
          for (const id of media?.peers.keys() || [])
            if (!participants.some((p) => p.user_id === id)) media?.remove(id);
          for (const signal of result.signals) {
            if (
              participants.some(
                (p) => p.user_id === signal.sender_id && p.client_id === signal.sender_client,
              )
            )
              await media?.receive(signal.sender_id, signal.sender_client, signal.payload);
          }
          cursor.current = result.cursor;
          if (result.has_more) again.current = true;
        } else {
          const result = await api<Listing>('/api/calls');
          if (!mounted.current) return;
          ice.current = result.ice_servers;
          setAvailable(result.calls);
          const ring = result.calls.find(
            (c) =>
              c.created_by !== user.id &&
              c.ring_until > Date.now() &&
              c.participants.some((p) => p.user_id === user.id && p.state === 'invited'),
          );
          setIncoming(ring || null);
        }
      } while (again.current && mounted.current);
    } catch (err) {
      if (current.current) {
        if (err instanceof ApiError && [401, 403, 404, 410].includes(err.status))
          reset('This call is no longer available.');
        else setNotice('Connection interrupted. Trying again…');
      }
    } finally {
      running.current = false;
    }
  }, [user.id, reset]);
  refreshRef.current = refresh;
  const publishMedia = async () => {
    const media = engine.current,
      active = current.current;
    if (media && active)
      await post(`/api/calls/${active.id}/media`, {
        client_id: client.current,
        microphone: !!media.tracks.microphone?.enabled,
        camera: !!media.tracks.camera,
        sharing: !!media.tracks.screen,
      });
  };
  function watchHardware(track: MediaStreamTrack, slot: 'microphone' | 'camera') {
    track.addEventListener('ended', () => {
      const media = engine.current;
      if (!media || media.closed || media.tracks[slot] !== track) return;
      void media
        .replace(slot, null)
        .then(() => {
          if (slot === 'microphone') setMicrophone(false);
          else {
            setCamera(false);
            setLocalCamera(null);
          }
          setNotice(
            `${slot === 'microphone' ? 'Microphone' : 'Camera'} disconnected. Choose a device in call settings.`,
          );
          return publishMedia();
        })
        .catch(() => {});
    });
  }
  const createEngine = useCallback(
    (active: Call, tracks: MediaStreamTrack[]) => {
      engine.current?.close();
      const media = new CallMedia(
        user.id,
        ice.current,
        async (target_id, target_client, signal) => {
          const nonce = crypto.randomUUID();
          // Same nonce makes a retry safe when the HTTP response was lost after commit.
          let last: unknown;
          for (let attempt = 0; attempt < 3; attempt++) {
            if (media.closed) return;
            try {
              await post(`/api/calls/${active.id}/signal`, {
                client_id: client.current,
                target_id,
                target_client,
                nonce,
                ...signal,
              });
              return;
            } catch (err) {
              last = err;
              if (err instanceof ApiError && [401, 403, 404, 410].includes(err.status)) break;
              await new Promise((resolve) => setTimeout(resolve, 400 * (attempt + 1)));
            }
          }
          throw last;
        },
        () => {
          if (mounted.current && engine.current === media)
            setPeers([...media.peers.values()].map((p) => ({ ...p })));
        },
        (message) => {
          if (mounted.current && engine.current === media) setNotice(message);
        },
      );
      engine.current = media;
      for (const track of tracks)
        watchHardware(track, track.kind === 'audio' ? 'microphone' : 'camera');
      media.tracks.microphone = tracks.find((t) => t.kind === 'audio') || null;
      media.tracks.camera = tracks.find((t) => t.kind === 'video') || null;
      setMicrophone(!!media.tracks.microphone);
      setCamera(!!media.tracks.camera);
      setLocalCamera(media.tracks.camera ? new MediaStream([media.tracks.camera]) : null);
      current.current = active;
      setCall(active);
      setIncoming(null);
      cursor.current = 0;
      setMinimized(false);
      setNotice('');
      setError('');
      void enumerate();
      void refreshRef.current();
    },
    [user.id, enumerate],
  );
  const acquire = async (video: boolean) => {
    if (!navigator.mediaDevices?.getUserMedia || typeof RTCPeerConnection === 'undefined')
      throw new Error('Calling requires a supported browser and HTTPS.');
    const audio = await navigator.mediaDevices.getUserMedia({
      audio: micConstraints(microphoneId),
    });
    if (video) {
      try {
        const picture = await navigator.mediaDevices.getUserMedia({
          video: cameraConstraints(cameraId),
        });
        for (const t of picture.getTracks()) audio.addTrack(t);
      } catch {
        setError('Camera unavailable. Joined with voice; you can enable video later.');
      }
    }
    return audio.getTracks();
  };
  async function start(conversation_id: string, kind: 'voice' | 'video') {
    if (busy) return;
    if (current.current) {
      setMinimized(false);
      setError('End your current call before starting another.');
      return;
    }
    setBusy(true);
    setError('');
    let tracks: MediaStreamTrack[] = [];
    try {
      tracks = await acquire(kind === 'video');
      const room = await post<Call>('/api/calls', {
        conversation_id,
        kind,
        client_id: client.current,
      });
      createEngine(room, tracks);
      if (kind === 'video' && !tracks.some((t) => t.kind === 'video'))
        setError(
          'Camera unavailable. Your voice call is connected; you can try enabling video later.',
        );
      await publishMedia().catch(() =>
        setNotice('Updating call controls. Your media connection remains active.'),
      );
    } catch (err) {
      tracks.forEach((t) => t.stop());
      setError(friendlyError(err));
    } finally {
      setBusy(false);
    }
  }
  async function join(room: Call, video = room.kind === 'video') {
    if (busy || current.current) return;
    setBusy(true);
    setError('');
    let tracks: MediaStreamTrack[] = [];
    try {
      tracks = await acquire(video);
      const active = await post<Call>(`/api/calls/${room.id}/join`, {
        client_id: client.current,
        microphone: tracks.some((t) => t.kind === 'audio'),
        camera: tracks.some((t) => t.kind === 'video'),
        sharing: false,
      });
      createEngine(active, tracks);
      if (video && !tracks.some((t) => t.kind === 'video'))
        setError('Camera unavailable. Joined with voice; you can enable video later.');
    } catch (err) {
      tracks.forEach((t) => t.stop());
      setError(friendlyError(err));
    } finally {
      setBusy(false);
    }
  }
  async function leave() {
    const active = current.current;
    reset();
    setIncoming(null);
    if (active)
      try {
        await post(`/api/calls/${active.id}/leave`, { client_id: client.current });
      } catch {
        setNotice('Call closed. The server will release its connection shortly.');
      }
    await refresh();
  }
  async function decline(room: Call) {
    setBusy(true);
    try {
      await post(`/api/calls/${room.id}/decline`);
      setIncoming(null);
      await refresh();
    } catch (err) {
      setError(friendlyError(err));
    } finally {
      setBusy(false);
    }
  }
  async function toggleMicrophone(device?: string) {
    const media = engine.current;
    if (!media) return;
    setBusy(true);
    try {
      if (device || !media.tracks.microphone) {
        const stream = await navigator.mediaDevices.getUserMedia({
          audio: micConstraints(device || microphoneId),
        });
        const track = stream.getAudioTracks()[0];
        if (device && media.tracks.microphone) track.enabled = media.tracks.microphone.enabled;
        await media.replace('microphone', track);
        watchHardware(track, 'microphone');
        if (device) setMicrophoneId(device);
      } else media.tracks.microphone.enabled = !media.tracks.microphone.enabled;
      setMicrophone(!!media.tracks.microphone?.enabled);
      await publishMedia();
      await enumerate();
    } catch (err) {
      setError(friendlyError(err));
    } finally {
      setBusy(false);
    }
  }
  async function toggleCamera(device?: string) {
    const media = engine.current;
    if (!media) return;
    if (device && !media.tracks.camera) {
      setCameraId(device);
      return;
    }
    setBusy(true);
    try {
      if (media.tracks.camera && !device) {
        await media.replace('camera', null);
        setLocalCamera(null);
        setCamera(false);
      } else {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: cameraConstraints(device || cameraId),
        });
        await media.replace('camera', stream.getVideoTracks()[0]);
        watchHardware(stream.getVideoTracks()[0], 'camera');
        setLocalCamera(stream);
        setCamera(true);
        if (device) setCameraId(device);
      }
      await publishMedia();
      await enumerate();
    } catch (err) {
      setError(friendlyError(err));
    } finally {
      setBusy(false);
    }
  }
  async function stopScreen() {
    const media = engine.current;
    if (!media) return;
    await media.replace('screen', null);
    await media.replace('screenAudio', null);
    setLocalScreen(null);
    setSharing(false);
    await publishMedia();
  }
  async function toggleScreen() {
    if (sharing) {
      await stopScreen().catch((err) => setError(friendlyError(err)));
      return;
    }
    if (!navigator.mediaDevices?.getDisplayMedia) {
      setError(
        'Screen sharing is not supported by this browser. Try desktop Chrome, Edge, or Firefox.',
      );
      return;
    }
    // Invoke directly in the click's activation scope: never put an HTTP request before this.
    const capture = navigator.mediaDevices.getDisplayMedia({
      video: { frameRate: { ideal: 15, max: 30 } },
      audio: true,
      systemAudio: 'include',
    } as DisplayMediaStreamOptions);
    setBusy(true);
    try {
      const stream = await capture,
        media = engine.current;
      if (!media || media.closed) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      const track = stream.getVideoTracks()[0];
      await media.replace('screen', track);
      await media.replace('screenAudio', stream.getAudioTracks()[0] || null);
      track.onended = () => {
        void stopScreen().catch(() => {});
      };
      setLocalScreen(new MediaStream([track]));
      setSharing(true);
      await publishMedia();
      if (!stream.getAudioTracks().length)
        setNotice('Screen shared. This source/browser did not provide shared audio.');
    } catch (err) {
      if (!(err instanceof DOMException && err.name === 'NotAllowedError'))
        setError(friendlyError(err));
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    mounted.current = true;
    client.current = crypto.randomUUID();
    const update = () => void refreshRef.current();
    const online = () => {
      engine.current?.restart();
      update();
    };
    const unlock = () => {
      sound.current ||= new AudioContext();
      void sound.current.resume().catch(() => {});
    };
    const pagehide = () => {
      const active = current.current;
      if (active)
        navigator.sendBeacon(
          `${API}/api/calls/${active.id}/leave`,
          new Blob([JSON.stringify({ client_id: client.current })], { type: 'application/json' }),
        );
      engine.current?.close();
    };
    window.addEventListener('ripple:call', update);
    window.addEventListener('online', online);
    window.addEventListener('pagehide', pagehide);
    document.addEventListener('pointerdown', unlock, { once: true });
    navigator.mediaDevices?.addEventListener('devicechange', enumerate);
    const timer = setInterval(() => {
      if (current.current || lastNotice.current) update();
    }, 5000);
    update();
    return () => {
      pagehide();
      mounted.current = false;
      clearInterval(timer);
      window.removeEventListener('ripple:call', update);
      window.removeEventListener('online', online);
      window.removeEventListener('pagehide', pagehide);
      document.removeEventListener('pointerdown', unlock);
      navigator.mediaDevices?.removeEventListener('devicechange', enumerate);
      void sound.current?.close();
      sound.current = null;
    };
  }, [enumerate, user.id]);
  useEffect(() => {
    if (!incoming) {
      lastNotice.current = null;
      return;
    }
    const caller = incoming.participants.find((p) => p.user_id === incoming.created_by);
    const ring = () => {
      if (Date.now() >= incoming.ring_until) return;
      if (!userRef.current.sounds) return;
      const context = (sound.current ||= new AudioContext());
      if (context.state !== 'running') {
        void context.resume().catch(() => {});
        return;
      }
      for (const frequency of [440, 480]) {
        const tone = context.createOscillator(),
          gain = context.createGain();
        tone.frequency.value = frequency;
        gain.gain.setValueAtTime(0.015, context.currentTime);
        gain.gain.exponentialRampToValueAtTime(0.001, context.currentTime + 0.7);
        tone.connect(gain);
        gain.connect(context.destination);
        tone.start();
        tone.stop(context.currentTime + 0.75);
      }
    };
    if (
      lastNotice.current !== incoming.id &&
      userRef.current.notifications &&
      typeof Notification !== 'undefined' &&
      Notification.permission === 'granted' &&
      !document.hasFocus()
    ) {
      const notification = new Notification(`${caller?.name || 'Someone'} is calling`, {
        body: `Incoming ${incoming.kind} call`,
        tag: 'ripple-call',
      });
      notification.onclick = () => {
        window.focus();
        notification.close();
      };
    }
    lastNotice.current = incoming.id;
    ring();
    const timer = setInterval(ring, 2400);
    return () => clearInterval(timer);
  }, [incoming?.id]); // Ringing is tied to the invitation, not each state refresh.
  return {
    call,
    incoming,
    available,
    peers,
    microphone,
    camera,
    sharing,
    localCamera,
    localScreen,
    minimized,
    setMinimized,
    busy,
    error,
    setError,
    notice,
    setNotice,
    devices,
    microphoneId,
    cameraId,
    speakerId,
    setSpeakerId,
    enumerate,
    start,
    join,
    leave,
    decline,
    toggleMicrophone,
    toggleCamera,
    toggleScreen,
    retry: () => {
      engine.current?.restart();
      void refresh();
    },
  };
}
export type Calls = ReturnType<typeof useCalls>;
