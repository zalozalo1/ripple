'use client';
import { useRef, useState, useEffect } from 'react';
import {
  Paperclip,
  Smile,
  Send,
  Mic,
  X,
  LoaderCircle,
  Square,
  Reply,
  Pencil,
  FileText,
} from 'lucide-react';
import { api, attachmentUrl, post } from '@/lib/api';
import type { Attachment, Message, QueuedMessage } from '@/lib/types';
import { IconButton } from './ui';

const EMOJIS = [
  '😊',
  '❤️',
  '😂',
  '✨',
  '🙌',
  '👋',
  '🔥',
  '🥹',
  '👍',
  '🎉',
  '🌿',
  '☀️',
  '💚',
  '🤍',
  '😍',
  '🤔',
  '😮',
  '😢',
  '🙏',
  '🫶',
  '👀',
  '💯',
  '✌️',
  '🌸',
  '☕',
  '🎨',
  '🚀',
  '🎶',
  '🍃',
  '💌',
  '🌈',
  '🪴',
];

export function Composer({
  cid,
  disabled,
  reply,
  edit,
  onCancel,
  onSend,
  onEdited,
  report,
  onArrowUp,
}: {
  cid: string;
  disabled: boolean;
  reply: Message | null;
  edit: Message | null;
  onCancel: () => void;
  onSend: (value: Omit<QueuedMessage, 'cid' | 'client_id' | 'created_at'>) => void;
  onEdited: () => void;
  report: (e: unknown) => void;
  onArrowUp: () => void;
}) {
  const [text, setText] = useState(''),
    [upload, setUpload] = useState<Attachment | null>(null),
    [busy, setBusy] = useState(false),
    [emoji, setEmoji] = useState(false),
    [recording, setRecording] = useState(false),
    [seconds, setSeconds] = useState(0);
  const input = useRef<HTMLTextAreaElement>(null),
    fileInput = useRef<HTMLInputElement>(null),
    gifInput = useRef<HTMLInputElement>(null),
    recorder = useRef<MediaRecorder | null>(null),
    stream = useRef<MediaStream | null>(null),
    lastTyping = useRef(0),
    cancelledRecording = useRef(false);
  useEffect(() => {
    if (edit) setText(edit.text);
    input.current?.focus();
  }, [edit, reply]);
  useEffect(() => {
    setText(localStorage.getItem(`ripple-draft:${cid}`) || '');
    setUpload(null);
  }, [cid]);
  useEffect(() => {
    if (input.current) {
      input.current.style.height = 'auto';
      input.current.style.height = `${Math.min(140, input.current.scrollHeight)}px`;
    }
  }, [text]);
  useEffect(
    () => () => {
      cancelledRecording.current = true;
      if (recorder.current?.state === 'recording') recorder.current.stop();
      stream.current?.getTracks().forEach((t) => t.stop());
    },
    [],
  );
  useEffect(() => {
    if (!recording) return;
    const timer = setInterval(
      () =>
        setSeconds((old) => {
          if (old >= 119) {
            recorder.current?.stop();
            return old;
          }
          return old + 1;
        }),
      1000,
    );
    return () => clearInterval(timer);
  }, [recording]);
  async function attach(file: File) {
    if (file.size > 2 * 1048576) {
      report(new Error('Files can be up to 2 MB.'));
      return;
    }
    setBusy(true);
    try {
      const form = new FormData();
      form.append('file', file);
      setUpload(await api<Attachment>('/api/attachments', { method: 'POST', body: form }));
    } catch (err) {
      report(err);
    } finally {
      setBusy(false);
    }
  }
  async function submit() {
    if (disabled || busy || (!text.trim() && !upload)) return;
    if (edit) {
      setBusy(true);
      try {
        await api(`/api/messages/${edit.id}`, {
          method: 'PATCH',
          body: JSON.stringify({ text, version: edit.version }),
        });
        setText('');
        onCancel();
        onEdited();
      } catch (err) {
        report(err);
      } finally {
        setBusy(false);
      }
      return;
    }
    onSend({
      text: text.trim(),
      reply_id: reply?.id,
      attachment_id: upload?.id,
      attachment: upload || undefined,
    });
    setText('');
    setUpload(null);
    onCancel();
    localStorage.removeItem(`ripple-draft:${cid}`);
    void post(`/api/conversations/${cid}/typing`, { typing: false }).catch(() => {});
    input.current?.focus();
  }
  async function voice() {
    if (recording) {
      recorder.current?.stop();
      return;
    }
    try {
      if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder)
        throw new Error('Voice recording needs a supported browser and HTTPS or localhost.');
      stream.current = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mime = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4'].find((m) =>
        MediaRecorder.isTypeSupported(m),
      );
      recorder.current = new MediaRecorder(stream.current, mime ? { mimeType: mime } : undefined);
      const chunks: BlobPart[] = [];
      cancelledRecording.current = false;
      recorder.current.ondataavailable = (e) => {
        if (e.data.size) chunks.push(e.data);
      };
      recorder.current.onstop = () => {
        setRecording(false);
        stream.current?.getTracks().forEach((t) => t.stop());
        if (cancelledRecording.current) return;
        const type = recorder.current?.mimeType.split(';')[0] || 'audio/webm';
        void attach(
          new File(chunks, `Voice message.${type.includes('mp4') ? 'm4a' : 'webm'}`, { type }),
        );
      };
      recorder.current.start(1000);
      setRecording(true);
      setSeconds(0);
    } catch (err) {
      report(err);
    }
  }
  return (
    <div
      className="composer-area"
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault();
        if (e.dataTransfer.files[0] && !disabled) void attach(e.dataTransfer.files[0]);
      }}
    >
      {(reply || edit) && (
        <div className="composer-context">
          <span>{edit ? <Pencil size={16} /> : <Reply size={16} />}</span>
          <div>
            <strong>{edit ? 'Editing your message' : 'Replying to a message'}</strong>
            <p>{(edit || reply)?.text || 'Attachment'}</p>
          </div>
          <IconButton
            label="Cancel reply or edit"
            onClick={() => {
              if (edit) setText('');
              onCancel();
            }}
          >
            <X size={16} />
          </IconButton>
        </div>
      )}
      {upload && (
        <div className="upload-preview">
          {upload.mime.startsWith('image/') ? (
            <img src={attachmentUrl(upload.id)} alt={upload.name} />
          ) : (
            <FileText size={25} />
          )}
          <div>
            <strong>{upload.name}</strong>
            <span>{(upload.size / 1024).toFixed(0)} KB · Ready to send</span>
          </div>
          <IconButton label="Remove attachment" onClick={() => setUpload(null)}>
            <X size={16} />
          </IconButton>
        </div>
      )}
      {emoji && (
        <div className="emoji-picker" aria-label="Emoji picker">
          <div>
            <strong>A little expression</strong>
            <IconButton label="Close emoji picker" onClick={() => setEmoji(false)}>
              <X size={15} />
            </IconButton>
          </div>
          <div className="emoji-grid">
            {EMOJIS.map((e) => (
              <button
                key={e}
                onClick={() => {
                  setText((old) => old + e);
                  setEmoji(false);
                  input.current?.focus();
                }}
              >
                {e}
              </button>
            ))}
          </div>
        </div>
      )}
      <div className={`composer ${recording ? 'is-recording' : ''}`}>
        <IconButton
          label="Attach a file"
          disabled={disabled || busy || !!edit || recording}
          onClick={() => fileInput.current?.click()}
        >
          {busy ? <LoaderCircle size={20} className="spin" /> : <Paperclip size={20} />}
        </IconButton>
        {recording ? (
          <div className="recording-status">
            <i />
            <strong>Recording your voice</strong>
            <span>
              {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, '0')}
            </span>
            <button
              onClick={() => {
                cancelledRecording.current = true;
                recorder.current?.stop();
              }}
            >
              Cancel
            </button>
          </div>
        ) : (
          <textarea
            ref={input}
            aria-label="Message"
            placeholder={
              disabled ? 'Messaging is unavailable here' : 'A little hello goes a long way…'
            }
            value={text}
            disabled={disabled}
            rows={1}
            maxLength={8000}
            onChange={(e) => {
              setText(e.target.value);
              if (!edit) localStorage.setItem(`ripple-draft:${cid}`, e.target.value);
              if (Date.now() - lastTyping.current > 2000) {
                lastTyping.current = Date.now();
                void post(`/api/conversations/${cid}/typing`, { typing: true }).catch(() => {});
              }
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                void submit();
              }
              if (e.key === 'Escape') {
                setEmoji(false);
                onCancel();
              }
              if (e.key === 'ArrowUp' && !text) {
                e.preventDefault();
                onArrowUp();
              }
            }}
            onPaste={(e) => {
              const file = Array.from(e.clipboardData.files)[0];
              if (file && !disabled) {
                e.preventDefault();
                void attach(file);
              }
            }}
          />
        )}
        {!recording && (
          <div className="composer-tools">
            <IconButton
              label="Choose a GIF"
              disabled={disabled || !!edit}
              onClick={() => gifInput.current?.click()}
            >
              <span className="gif-icon">GIF</span>
            </IconButton>
            <IconButton
              label="Choose an emoji"
              active={emoji}
              disabled={disabled}
              onClick={() => setEmoji(!emoji)}
            >
              <Smile size={21} />
            </IconButton>
          </div>
        )}
        {recording ? (
          <button
            className="send-button recording-stop"
            aria-label="Stop recording"
            onClick={() => recorder.current?.stop()}
          >
            <Square size={16} fill="currentColor" />
          </button>
        ) : text.trim() || upload || edit ? (
          <button
            className="send-button"
            aria-label={edit ? 'Save edit' : 'Send message'}
            disabled={disabled || busy}
            onClick={() => void submit()}
          >
            <Send size={18} />
          </button>
        ) : (
          <IconButton
            label="Record a voice message"
            className="voice-button"
            disabled={disabled || busy}
            onClick={() => void voice()}
          >
            <Mic size={21} />
          </IconButton>
        )}
        <input
          ref={fileInput}
          type="file"
          className="hidden-input"
          onChange={(e) => {
            if (e.target.files?.[0]) void attach(e.target.files[0]);
            e.target.value = '';
          }}
        />
        <input
          ref={gifInput}
          type="file"
          accept="image/gif"
          className="hidden-input"
          onChange={(e) => {
            if (e.target.files?.[0]) void attach(e.target.files[0]);
            e.target.value = '';
          }}
        />
      </div>
      <div className="composer-caption">
        <span>
          <span className="composer-spark">✳</span> A space for your everyday.
        </span>
        <span>
          Enter to send <i>·</i> Shift + Enter for a new line
        </span>
      </div>
    </div>
  );
}
