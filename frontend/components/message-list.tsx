'use client';
import { useRef, useEffect, useState } from 'react';
import {
  Check,
  CheckCheck,
  Clock3,
  MoreHorizontal,
  Reply,
  SmilePlus,
  Forward,
  Pencil,
  Trash2,
  Copy,
  Download,
  FileText,
  LoaderCircle,
  ArrowDown,
  Undo2,
  RotateCcw,
  Phone,
  Video,
} from 'lucide-react';
import type { Conversation, Message, User } from '@/lib/types';
import { attachmentUrl, clockTime } from '@/lib/api';
import { Avatar, IconButton } from './ui';

export function MessageList({
  messages,
  conversation,
  user,
  loading,
  hasMore,
  onOlder,
  onReply,
  onEdit,
  onForward,
  onDelete,
  onReact,
  onJump,
  onRetry,
  onAtBottom,
  onCall,
}: {
  messages: Message[];
  conversation: Conversation;
  user: User;
  loading: boolean;
  hasMore: boolean;
  onOlder: () => Promise<void>;
  onReply: (m: Message) => void;
  onEdit: (m: Message) => void;
  onForward: (m: Message) => void;
  onDelete: (m: Message, everyone: boolean) => void;
  onReact: (m: Message, emoji: string) => void;
  onJump: (id: number) => void;
  onRetry: (m: Message) => void;
  onAtBottom: (v: boolean) => void;
  onCall: (kind: 'voice' | 'video') => void;
}) {
  const scroll = useRef<HTMLDivElement>(null),
    bottom = useRef<HTMLDivElement>(null),
    nearBottom = useRef(true),
    lastId = useRef<number | null>(null);
  const [menu, setMenu] = useState<number | null>(null),
    [reaction, setReaction] = useState<number | null>(null),
    [older, setOlder] = useState(false),
    [showDown, setShowDown] = useState(false);
  useEffect(() => {
    nearBottom.current = true;
    lastId.current = null;
    setMenu(null);
    setReaction(null);
  }, [conversation.id]);
  useEffect(() => {
    const newest = messages.at(-1)?.id;
    if (lastId.current !== newest) {
      const initial = lastId.current === null;
      if (nearBottom.current || messages.at(-1)?.sender_id === user.id)
        requestAnimationFrame(() =>
          bottom.current?.scrollIntoView({
            behavior: initial ? 'instant' : 'smooth',
            block: 'end',
          }),
        );
      lastId.current = newest ?? null;
    }
  }, [messages, user.id]);
  useEffect(() => {
    const close = (e: MouseEvent) => {
      if (
        !(e.target as HTMLElement).closest('.message-actions,.message-popover,.reaction-picker')
      ) {
        setMenu(null);
        setReaction(null);
      }
    };
    document.addEventListener('click', close);
    return () => document.removeEventListener('click', close);
  }, []);
  async function load() {
    if (older) return;
    setOlder(true);
    const height = scroll.current?.scrollHeight || 0;
    try {
      await onOlder();
      requestAnimationFrame(() => {
        if (scroll.current) scroll.current.scrollTop += scroll.current.scrollHeight - height;
      });
    } finally {
      setOlder(false);
    }
  }
  const lastMine = messages.filter((m) => m.sender_id === user.id && !m.deleted).at(-1)?.id;
  return (
    <div className="message-area-wrap">
      <div
        className="message-scroll"
        ref={scroll}
        onLoadCapture={() => {
          if (nearBottom.current)
            requestAnimationFrame(() => bottom.current?.scrollIntoView({ block: 'end' }));
        }}
        onScroll={() => {
          if (scroll.current) {
            nearBottom.current =
              scroll.current.scrollHeight - scroll.current.scrollTop - scroll.current.clientHeight <
              100;
            setShowDown(!nearBottom.current);
            onAtBottom(nearBottom.current);
          }
        }}
      >
        {hasMore && (
          <button className="load-older" onClick={() => void load()} disabled={older}>
            {older ? <LoaderCircle className="spin" size={14} /> : <Clock3 size={14} />}Earlier in
            the conversation
          </button>
        )}
        {loading && !messages.length ? (
          <div className="message-skeletons">
            <i />
            <i />
            <i />
            <i />
          </div>
        ) : !messages.length ? (
          <div className="chat-empty">
            <span>👋</span>
            <h3>The beginning of a good conversation.</h3>
            <p>Say a little hello. Make someone’s day.</p>
          </div>
        ) : null}
        {messages.map((m, index) => {
          if (m.call_data && !m.deleted) {
            const record = JSON.parse(m.call_data) as {
              kind: 'voice' | 'video';
              status: string;
              duration: number;
              participants?: string[];
            };
            if (
              record.status === 'completed' &&
              record.participants &&
              !record.participants.includes(user.id)
            )
              record.status = 'missed';
            return (
              <div
                key={m.id}
                id={`message-${m.id}`}
                className={`call-history ${record.status === 'missed' ? 'missed' : ''}`}
              >
                <span className="call-history-icon">
                  {record.kind === 'video' ? <Video size={20} /> : <Phone size={20} />}
                </span>
                <div>
                  <strong>
                    {record.status === 'missed'
                      ? 'Missed'
                      : record.status === 'declined'
                        ? 'Declined'
                        : record.status === 'completed'
                          ? 'Completed'
                          : ''}{' '}
                    {record.kind} call
                  </strong>
                  <small>
                    {clockTime(m.created_at)}
                    {record.duration > 0
                      ? ` · ${Math.floor(record.duration / 60)}:${String(Math.floor(record.duration % 60)).padStart(2, '0')}`
                      : ''}
                  </small>
                </div>
                <button onClick={() => onCall(record.kind)} disabled={conversation.blocked}>
                  Call again
                </button>
              </div>
            );
          }
          const mine = m.sender_id === user.id,
            author = conversation.members.find((p) => p.id === m.sender_id),
            previous = messages[index - 1],
            next = messages[index + 1];
          const day = new Date(m.created_at).toDateString(),
            newDay = !previous || new Date(previous.created_at).toDateString() !== day;
          const grouped =
            previous?.sender_id === m.sender_id &&
            !newDay &&
            m.created_at - previous.created_at < 300000;
          const lastInGroup =
            next?.sender_id !== m.sender_id || next.created_at - m.created_at > 300000;
          const others = conversation.members.filter((p) => p.id !== user.id),
            seen = others.filter((p) => p.last_read >= m.id),
            delivered = others.some((p) => p.last_delivered >= m.id);
          const reactions = Object.entries(
            m.reactions.reduce<Record<string, number>>(
              (acc, r) => ({ ...acc, [r.emoji]: (acc[r.emoji] || 0) + 1 }),
              {},
            ),
          );
          return (
            <div key={`${m.id}:${m.client_id}`}>
              {newDay && (
                <div className="day-divider">
                  <span />
                  {day === new Date().toDateString()
                    ? 'Today'
                    : new Date(m.created_at).toLocaleDateString([], {
                        month: 'long',
                        day: 'numeric',
                        year:
                          new Date(m.created_at).getFullYear() !== new Date().getFullYear()
                            ? 'numeric'
                            : undefined,
                      })}
                  <span />
                </div>
              )}
              <div
                id={`message-${m.id}`}
                className={`message-row ${mine ? 'mine' : 'theirs'} ${grouped ? 'grouped' : ''} ${m.deleted ? 'deleted-message' : ''}`}
                onContextMenu={(e) => {
                  if (!m.deleted && !m.pending) {
                    e.preventDefault();
                    setMenu(m.id);
                    setReaction(null);
                  }
                }}
              >
                {!mine && (
                  <div className="message-avatar">
                    {lastInGroup && (
                      <Avatar
                        user={author || { name: 'Former member', color: '#9ba397' }}
                        size={30}
                      />
                    )}
                  </div>
                )}
                <div className="message-content">
                  {!mine && !grouped && (
                    <div className="message-author">
                      {author?.name || 'Former member'}
                      <time>{clockTime(m.created_at)}</time>
                    </div>
                  )}
                  {!!m.forwarded && !m.deleted && (
                    <div className="forwarded-label">
                      <Forward size={12} />
                      Forwarded
                    </div>
                  )}
                  {m.reply && (
                    <button className="reply-preview" onClick={() => onJump(m.reply!.id)}>
                      <Reply size={13} />
                      <div>
                        <strong>{m.reply.name}</strong>
                        <span>{m.reply.text || 'Attachment'}</span>
                      </div>
                    </button>
                  )}
                  <div
                    tabIndex={m.deleted || m.pending ? undefined : 0}
                    className={`message-bubble ${m.attachment && !m.text ? 'attachment-only' : ''}`}
                    onKeyDown={(e) => {
                      if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) {
                        e.preventDefault();
                        setMenu(m.id);
                      }
                    }}
                  >
                    {m.deleted ? (
                      <span className="unsent">
                        <Undo2 size={14} />
                        This message was unsent
                      </span>
                    ) : (
                      <>
                        {m.attachment && <AttachmentView attachment={m.attachment} />}
                        {m.text && (
                          <p>
                            <LinkedText text={m.text} />
                          </p>
                        )}
                      </>
                    )}
                    {m.edited_at && !m.deleted && <small className="edited-label">edited</small>}
                  </div>
                  {reactions.length > 0 && (
                    <div className="message-reactions">
                      {reactions.map(([emoji, count]) => (
                        <button
                          className={
                            m.reactions.some((r) => r.user_id === user.id && r.emoji === emoji)
                              ? 'own-reaction'
                              : ''
                          }
                          key={emoji}
                          title={`${count} reaction${count === 1 ? '' : 's'}`}
                          onClick={() => onReact(m, emoji)}
                        >
                          {emoji}
                          <span>{count}</span>
                        </button>
                      ))}
                    </div>
                  )}
                  {mine && (m.id === lastMine || m.pending) && (
                    <div className={`message-status ${m.failed ? 'failed' : ''}`}>
                      {m.failed ? (
                        <button onClick={() => onRetry(m)}>
                          <RotateCcw size={11} />
                          Couldn’t send · Retry
                        </button>
                      ) : m.pending ? (
                        <>
                          <Clock3 size={11} /> {navigator.onLine ? 'Sending' : 'Queued offline'}
                        </>
                      ) : seen.length ? (
                        <>
                          <CheckCheck size={13} />
                          Seen
                          {conversation.kind === 'group'
                            ? ` by ${seen.map((p) => p.name.split(' ')[0]).join(', ')}`
                            : ''}
                        </>
                      ) : delivered ? (
                        <>
                          <CheckCheck size={13} />
                          Delivered
                        </>
                      ) : (
                        <>
                          <Check size={13} />
                          Sent
                        </>
                      )}
                      <time>{clockTime(m.created_at)}</time>
                    </div>
                  )}
                </div>
                {!m.deleted && !m.pending && (
                  <div className="message-actions">
                    <IconButton
                      label="React to message"
                      active={reaction === m.id}
                      onClick={() => {
                        setReaction(reaction === m.id ? null : m.id);
                        setMenu(null);
                      }}
                    >
                      <SmilePlus size={16} />
                    </IconButton>
                    <IconButton label="Reply to message" onClick={() => onReply(m)}>
                      <Reply size={16} />
                    </IconButton>
                    <IconButton
                      label="Message actions"
                      active={menu === m.id}
                      onClick={() => {
                        setMenu(menu === m.id ? null : m.id);
                        setReaction(null);
                      }}
                    >
                      <MoreHorizontal size={18} />
                    </IconButton>
                    {reaction === m.id && (
                      <div className="reaction-picker">
                        {['❤️', '👍', '😂', '😮', '😢', '🔥', '🎉', '👀'].map((e) => (
                          <button
                            key={e}
                            aria-label={`React ${e}`}
                            onClick={() => {
                              onReact(m, e);
                              setReaction(null);
                            }}
                          >
                            {e}
                          </button>
                        ))}
                      </div>
                    )}
                    {menu === m.id && (
                      <div className="message-popover">
                        <button
                          onClick={() => {
                            onReply(m);
                            setMenu(null);
                          }}
                        >
                          <Reply size={15} />
                          Reply
                        </button>
                        <button
                          onClick={() => {
                            onForward(m);
                            setMenu(null);
                          }}
                        >
                          <Forward size={15} />
                          Forward
                        </button>
                        {m.text && (
                          <button
                            onClick={() => {
                              void navigator.clipboard.writeText(m.text);
                              setMenu(null);
                            }}
                          >
                            <Copy size={15} />
                            Copy text
                          </button>
                        )}
                        {mine && (
                          <button
                            onClick={() => {
                              onEdit(m);
                              setMenu(null);
                            }}
                          >
                            <Pencil size={15} />
                            Edit message
                          </button>
                        )}
                        <button
                          onClick={() => {
                            onDelete(m, false);
                            setMenu(null);
                          }}
                        >
                          <Trash2 size={15} />
                          Delete for me
                        </button>
                        {mine && (
                          <button
                            className="danger"
                            onClick={() => {
                              onDelete(m, true);
                              setMenu(null);
                            }}
                          >
                            <Undo2 size={15} />
                            Unsend for everyone
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>
          );
        })}
        <div ref={bottom} className="scroll-anchor" />
      </div>
      {showDown && (
        <button
          className="scroll-to-bottom"
          aria-label="Jump to latest message"
          onClick={() => bottom.current?.scrollIntoView({ behavior: 'smooth' })}
        >
          <ArrowDown size={18} />
        </button>
      )}
    </div>
  );
}
function AttachmentView({ attachment: a }: { attachment: import('@/lib/types').Attachment }) {
  if (a.mime.startsWith('image/'))
    return (
      <a className="image-attachment" href={attachmentUrl(a.id)} target="_blank" rel="noreferrer">
        <img src={attachmentUrl(a.id)} alt={a.name} loading="lazy" onLoad={() => {}} />
        <span>
          <Download size={14} />
          View image
        </span>
      </a>
    );
  if (a.mime.startsWith('video/'))
    return (
      <video
        className="video-attachment"
        src={attachmentUrl(a.id)}
        controls
        preload="metadata"
        aria-label={a.name}
      />
    );
  if (a.mime.startsWith('audio/'))
    return (
      <div className="audio-attachment">
        <span>Voice message</span>
        <audio src={attachmentUrl(a.id)} controls preload="metadata" aria-label={a.name} />
      </div>
    );
  return (
    <a
      className="file-attachment"
      href={attachmentUrl(a.id, true)}
      target="_blank"
      rel="noreferrer"
    >
      <span>
        <FileText size={22} />
      </span>
      <div>
        <strong>{a.name}</strong>
        <small>
          {a.size > 1048576
            ? `${(a.size / 1048576).toFixed(1)} MB`
            : `${(a.size / 1024).toFixed(0)} KB`}
        </small>
      </div>
      <Download size={17} />
    </a>
  );
}
function LinkedText({ text }: { text: string }) {
  return text.split(/(https?:\/\/[^\s]+)/g).map((part, i) =>
    /^https?:\/\//.test(part) ? (
      <a key={i} href={part} target="_blank" rel="noreferrer">
        {part}
      </a>
    ) : (
      part
    ),
  );
}
