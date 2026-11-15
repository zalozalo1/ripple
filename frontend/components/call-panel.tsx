'use client';
import { useEffect, useRef, useState } from 'react';
import {
  Phone,
  PhoneOff,
  Video,
  VideoOff,
  Mic,
  MicOff,
  MonitorUp,
  Minimize2,
  Maximize2,
  Settings2,
  X,
  Volume2,
  RotateCcw,
  Users,
} from 'lucide-react';
import type { Calls, CallPerson } from '@/lib/use-calls';
import type { User } from '@/lib/types';
import { Avatar, IconButton } from './ui';

export const callDuration = (seconds: number) =>
  `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;
function VideoView({
  stream,
  label,
  mirror = false,
  screen = false,
}: {
  stream: MediaStream | null;
  label: string;
  mirror?: boolean;
  screen?: boolean;
}) {
  const ref = useRef<HTMLVideoElement>(null);
  const trackIds = stream
    ?.getTracks()
    .map((t) => t.id)
    .join(',');
  useEffect(() => {
    if (ref.current) {
      ref.current.srcObject = stream;
      void ref.current.play().catch(() => {});
    }
  }, [stream, trackIds]);
  return (
    <video
      ref={ref}
      autoPlay
      playsInline
      muted
      aria-label={label}
      className={`${mirror ? 'mirrored' : ''} ${screen ? 'shared-display' : ''}`}
    />
  );
}
function RemoteAudio({
  stream,
  speaker,
  onBlocked,
  retry,
  receivedBytes,
}: {
  stream: MediaStream;
  speaker: string;
  onBlocked: () => void;
  retry: number;
  receivedBytes: number;
}) {
  const ref = useRef<HTMLAudioElement>(null);
  const trackIds = stream
    .getTracks()
    .map((t) => t.id)
    .join(',');
  useEffect(() => {
    const audio = ref.current;
    if (!audio) return;
    audio.srcObject = stream;
    if (stream.getAudioTracks().length)
      void audio.play().catch((error) => {
        if (error instanceof DOMException && error.name === 'NotAllowedError') onBlocked();
      });
    return () => {
      audio.srcObject = null;
    };
  }, [stream, trackIds, onBlocked, retry]);
  useEffect(() => {
    const audio = ref.current;
    if (audio && 'setSinkId' in audio) void audio.setSinkId(speaker).catch(onBlocked);
  }, [speaker, onBlocked]);
  return <audio ref={ref} autoPlay data-call-audio data-received-bytes={receivedBytes} />;
}
function PersonTile({
  person,
  stream,
  local,
  connection,
}: {
  person: Pick<CallPerson, 'name' | 'color' | 'avatar_id' | 'microphone' | 'camera'>;
  stream: MediaStream | null;
  local?: boolean;
  connection?: string;
}) {
  return (
    <div className={`call-tile ${person.camera && stream ? 'with-video' : ''}`}>
      {person.camera && stream ? (
        <VideoView stream={stream} label={`${person.name} camera`} mirror={local} />
      ) : (
        <Avatar user={person} size={76} />
      )}
      <div className="call-tile-name">
        <span>
          {person.name}
          {local ? ' (you)' : ''}
        </span>
        {!person.microphone && <MicOff size={14} />}
      </div>
      {connection && connection !== 'connected' && (
        <span className="call-peer-status">
          {connection === 'failed'
            ? 'Unable to connect'
            : connection === 'disconnected'
              ? 'Reconnecting…'
              : 'Connecting…'}
        </span>
      )}
    </div>
  );
}
export function CallPanel({
  calls,
  user,
  onOpenChat,
}: {
  calls: Calls;
  user: User;
  onOpenChat: (id: string) => void;
}) {
  const [settings, setSettings] = useState(false),
    [clock, setClock] = useState(Date.now());
  const [audioBlocked, setAudioBlocked] = useState(false),
    [audioRetry, setAudioRetry] = useState(0);
  const blockedRef = useRef(() => setAudioBlocked(true));
  useEffect(() => {
    if (!calls.call && !calls.incoming) return;
    const timer = setInterval(() => setClock(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [calls.call?.id, calls.incoming?.id]);
  const active = calls.call,
    incoming = !active ? calls.incoming : null;
  const caller = incoming?.participants.find((p) => p.user_id === incoming.created_by);
  const elapsed = active?.answered_at ? Math.max(0, (clock - active.answered_at) / 1000) : 0;
  const joined = active?.participants.filter((p) => p.state === 'joined') || [];
  const disconnected = calls.peers.some((p) => p.connection !== 'connected');
  const status = !active?.answered_at
    ? 'Ringing…'
    : joined.length < 2
      ? 'Waiting for someone to join…'
      : disconnected
        ? 'Connecting…'
        : 'Connected';
  const screenPeer = calls.peers.find((p) =>
    active?.participants.some((person) => person.user_id === p.id && person.sharing),
  );
  const screenOwner = screenPeer
    ? active?.participants.find((p) => p.user_id === screenPeer.id)?.name
    : user.name;
  const screen = screenPeer?.screen || calls.localScreen;
  const title =
    active?.conversation_kind === 'group'
      ? active.conversation_name
      : active?.participants.find((p) => p.user_id !== user.id)?.name;
  const enableSpeaker =
    typeof HTMLMediaElement !== 'undefined' && 'setSinkId' in HTMLMediaElement.prototype;
  return (
    <>
      {calls.peers.map((peer) => (
        <RemoteAudio
          key={peer.id + peer.client}
          stream={peer.audio}
          speaker={calls.speakerId}
          onBlocked={blockedRef.current}
          retry={audioRetry}
          receivedBytes={peer.receivedBytes}
        />
      ))}
      {incoming && (
        <section
          className="incoming-call"
          role="dialog"
          aria-modal="false"
          aria-label="Incoming call"
        >
          <span className="call-eyebrow">
            <span className="ring-dot" /> INCOMING {incoming.kind.toUpperCase()} CALL
          </span>
          <Avatar user={caller || { name: 'Caller', color: '#8b9e84' }} size={68} />
          <h2>{caller?.name || 'Someone'} is calling.</h2>
          <p>
            {incoming.conversation_kind === 'group'
              ? `${incoming.conversation_name} · Up to 4 people`
              : 'A little closer, in real time.'}
          </p>
          <div className="incoming-actions">
            <button
              className="call-action danger"
              disabled={calls.busy}
              onClick={() => void calls.decline(incoming)}
            >
              <PhoneOff size={20} /> Decline
            </button>
            <button
              className="call-action accept"
              disabled={calls.busy}
              onClick={() => void calls.join(incoming)}
            >
              {incoming.kind === 'video' ? <Video size={20} /> : <Phone size={20} />} Accept call
            </button>
          </div>
          {incoming.kind === 'video' && (
            <button
              className="text-button"
              disabled={calls.busy}
              onClick={() => void calls.join(incoming, false)}
            >
              Answer with voice only
            </button>
          )}
          {calls.error && (
            <p role="alert" className="call-error">
              {calls.error}
            </p>
          )}
        </section>
      )}
      {active && (
        <section
          className={`call-window ${calls.minimized ? 'call-minimized' : ''}`}
          role="region"
          aria-label="Active call"
        >
          <header className="call-header">
            <div>
              <span className="call-eyebrow">
                {active.conversation_kind === 'group' ? 'YOUR LITTLE CIRCLE' : 'A LITTLE CLOSER'}
              </span>
              <h2>{title || 'Your call'}</h2>
              <p>
                <span className={disconnected ? '' : 'connected-dot'} />
                {status}{' '}
                <span aria-label="Call duration">
                  {active.answered_at ? callDuration(elapsed) : ''}
                </span>
              </p>
            </div>
            <div className="call-header-buttons">
              <IconButton
                label="Open call conversation"
                onClick={() => {
                  onOpenChat(active.conversation_id);
                  calls.setMinimized(true);
                }}
              >
                <Users size={19} />
              </IconButton>
              <IconButton
                label={calls.minimized ? 'Expand call' : 'Minimize call'}
                onClick={() => calls.setMinimized(!calls.minimized)}
              >
                {calls.minimized ? <Maximize2 size={19} /> : <Minimize2 size={19} />}
              </IconButton>
            </div>
          </header>
          {!calls.minimized && (
            <>
              {screen && (
                <div className="call-screen-stage">
                  <VideoView stream={screen} label={`${screenOwner} shared screen`} screen />
                  <span>{screenOwner} is sharing</span>
                </div>
              )}
              <div className={`call-grid ${screen ? 'with-screen' : ''}`}>
                <PersonTile
                  person={{ ...user, microphone: calls.microphone, camera: calls.camera }}
                  stream={calls.localCamera}
                  local
                />
                {joined
                  .filter((p) => p.user_id !== user.id)
                  .map((person) => {
                    const peer = calls.peers.find((p) => p.id === person.user_id);
                    return (
                      <PersonTile
                        key={person.user_id}
                        person={person}
                        stream={peer?.camera || null}
                        connection={peer?.connection || 'new'}
                      />
                    );
                  })}
                {!active.answered_at && (
                  <div className="call-waiting">
                    <div className="call-waves">
                      <Phone size={28} />
                    </div>
                    <h3>Calling your people…</h3>
                    <p>Waiting for an answer</p>
                  </div>
                )}
              </div>
              <div className="call-participants" aria-label="Call participants">
                {active.participants.map((p) => (
                  <span key={p.user_id}>
                    {p.name.split(' ')[0]}{' '}
                    <small>
                      {p.state === 'joined'
                        ? 'in call'
                        : p.state === 'invited'
                          ? 'ringing'
                          : p.state}
                    </small>
                  </span>
                ))}
                {active.conversation_kind === 'group' && <span>Up to 4 people</span>}
              </div>
              {(calls.notice || audioBlocked) && (
                <div className="call-notice" role="status">
                  {audioBlocked ? (
                    <button
                      onClick={() => {
                        setAudioBlocked(false);
                        setAudioRetry((n) => n + 1);
                      }}
                    >
                      <Volume2 size={15} /> Enable call audio
                    </button>
                  ) : (
                    calls.notice
                  )}
                  <button
                    title="Retry connection"
                    aria-label="Retry call connection"
                    onClick={calls.retry}
                  >
                    <RotateCcw size={15} />
                  </button>
                </div>
              )}
              {calls.error && (
                <div className="call-error" role="alert">
                  {calls.error}
                  <button aria-label="Dismiss call error" onClick={() => calls.setError('')}>
                    <X size={15} />
                  </button>
                </div>
              )}
              {settings && (
                <div className="call-device-settings">
                  <label>
                    Microphone
                    <select
                      aria-label="Call microphone"
                      value={calls.microphoneId}
                      disabled={calls.busy}
                      onChange={(e) => void calls.toggleMicrophone(e.target.value)}
                    >
                      <option value="default">System default</option>
                      {calls.devices
                        .filter((d) => d.kind === 'audioinput' && d.deviceId !== 'default')
                        .map((d, i) => (
                          <option key={d.deviceId} value={d.deviceId}>
                            {d.label || `Microphone ${i + 1}`}
                          </option>
                        ))}
                    </select>
                  </label>
                  <label>
                    Camera
                    <select
                      aria-label="Call camera"
                      value={calls.cameraId}
                      disabled={calls.busy}
                      onChange={(e) => void calls.toggleCamera(e.target.value)}
                    >
                      <option value="default">System default</option>
                      {calls.devices
                        .filter((d) => d.kind === 'videoinput')
                        .map((d, i) => (
                          <option key={d.deviceId} value={d.deviceId}>
                            {d.label || `Camera ${i + 1}`}
                          </option>
                        ))}
                    </select>
                  </label>
                  <label>
                    Speaker
                    {enableSpeaker ? (
                      <select
                        aria-label="Call speaker"
                        value={calls.speakerId}
                        onChange={(e) => calls.setSpeakerId(e.target.value)}
                      >
                        <option value="">System default</option>
                        {calls.devices
                          .filter((d) => d.kind === 'audiooutput' && d.deviceId !== 'default')
                          .map((d, i) => (
                            <option key={d.deviceId} value={d.deviceId}>
                              {d.label || `Speaker ${i + 1}`}
                            </option>
                          ))}
                      </select>
                    ) : (
                      <small>Choose the output in your system settings.</small>
                    )}
                  </label>
                </div>
              )}
            </>
          )}
          <footer className="call-controls">
            <button
              className={!calls.microphone ? 'is-off' : ''}
              aria-label={calls.microphone ? 'Mute microphone' : 'Unmute microphone'}
              disabled={calls.busy}
              onClick={() => void calls.toggleMicrophone()}
            >
              {calls.microphone ? <Mic size={21} /> : <MicOff size={21} />}
            </button>
            <button
              className={!calls.camera ? 'is-off' : ''}
              aria-label={calls.camera ? 'Turn camera off' : 'Turn camera on'}
              disabled={calls.busy}
              onClick={() => void calls.toggleCamera()}
            >
              {calls.camera ? <Video size={21} /> : <VideoOff size={21} />}
            </button>
            {!calls.minimized && (
              <>
                <button
                  className={calls.sharing ? 'is-sharing' : ''}
                  aria-label={calls.sharing ? 'Stop sharing screen' : 'Share screen'}
                  disabled={calls.busy}
                  onClick={() => void calls.toggleScreen()}
                >
                  <MonitorUp size={21} />
                </button>
                <button
                  aria-label="Call device settings"
                  onClick={() => {
                    setSettings(!settings);
                    void calls.enumerate();
                  }}
                >
                  <Settings2 size={21} />
                </button>
              </>
            )}
            <button
              className="end-call"
              aria-label={active.conversation_kind === 'group' ? 'Leave call' : 'End call'}
              onClick={() => void calls.leave()}
            >
              <PhoneOff size={22} />
            </button>
          </footer>
          {!calls.minimized && (
            <p className="call-footer-note">
              {calls.sharing
                ? 'To include sound, choose “Share audio” in your browser’s sharing picker.'
                : 'Your microphone and camera stay under your control.'}
            </p>
          )}
        </section>
      )}
      {!active && !incoming && (calls.error || calls.notice) && (
        <div className="connection-toast" role="alert">
          <span>{calls.error || calls.notice}</span>
          <button
            aria-label="Dismiss call notice"
            onClick={() => {
              calls.setError('');
              calls.setNotice('');
            }}
          >
            <X size={17} />
          </button>
        </div>
      )}
    </>
  );
}
