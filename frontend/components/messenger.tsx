'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  MessageCircle,
  Users,
  Archive,
  Settings as SettingsIcon,
  Search,
  SquarePen,
  MoreHorizontal,
  Pin,
  VolumeX,
  ArrowLeft,
  Info,
  ChevronDown,
  ChevronRight,
  Image as ImageIcon,
  FileText,
  BellOff,
  Bell,
  Trash2,
  UserPlus,
  Shield,
  LogOut,
  Check,
  ArrowUpRight,
  X,
  LoaderCircle,
  Sun,
  Moon,
  ArrowRight,
  Phone,
  Video,
} from 'lucide-react';
import { api, post, titleFor, personFor, relativeTime, clockTime, attachmentUrl } from '@/lib/api';
import { useMessenger } from '@/lib/use-messenger';
import type { Attachment, Conversation, Message, User } from '@/lib/types';
import { Avatar, Brand, EmptyArt, IconButton, Modal } from './ui';
import { Settings } from './settings';
import { NewConversation } from './new-conversation';
import { MessageList } from './message-list';
import { Composer } from './composer';
import { useCalls } from '@/lib/use-calls';
import { CallPanel } from './call-panel';

export function Messenger({
  user,
  onUpdate,
  onSessionLost,
  onLogout,
}: {
  user: User;
  onUpdate: (u: User) => void;
  onSessionLost: () => void;
  onLogout: () => void;
}) {
  const chat = useMessenger(user, onSessionLost, onUpdate);
  const calls = useCalls(user);
  const [section, setSection] = useState<'chats' | 'people' | 'archived'>('chats'),
    [filter, setFilter] = useState<'all' | 'unread' | 'groups'>('all'),
    [query, setQuery] = useState(''),
    [showInfo, setShowInfo] = useState(true),
    [newChat, setNewChat] = useState(false),
    [settings, setSettings] = useState(false),
    [dark, setDark] = useState(false),
    [reply, setReply] = useState<Message | null>(null),
    [edit, setEdit] = useState<Message | null>(null),
    [forward, setForward] = useState<Message | null>(null),
    [search, setSearch] = useState(false),
    [addTo, setAddTo] = useState<string | undefined>(),
    [confirm, setConfirm] = useState<{
      title: string;
      body: string;
      action: () => Promise<void>;
    } | null>(null),
    [media, setMedia] = useState<Attachment[]>([]),
    [topMenu, setTopMenu] = useState(false),
    [people, setPeople] = useState<User[]>([]),
    [mediaExpanded, setMediaExpanded] = useState(true),
    [membersExpanded, setMembersExpanded] = useState(false);
  const active = chat.conversations.find((c) => c.id === chat.activeId),
    other = active ? personFor(active, user.id) : null;
  const delivered = useRef<Record<string, number>>({}),
    read = useRef<Record<string, number>>({});
  const [focusVersion, setFocusVersion] = useState(0);
  const [atBottom, setAtBottom] = useState(true);
  const mediaVersion = chat.messages
    .map((m) => `${m.id}:${m.attachment_id}:${m.deleted}`)
    .join('|');
  useEffect(() => {
    setDark(localStorage.getItem('ripple-theme') === 'dark');
    setShowInfo(window.matchMedia('(min-width: 1001px)').matches);
  }, []);
  useEffect(() => {
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    localStorage.setItem('ripple-theme', dark ? 'dark' : 'light');
  }, [dark]);
  useEffect(() => {
    const focus = () => setFocusVersion((v) => v + 1);
    window.addEventListener('focus', focus);
    document.addEventListener('visibilitychange', focus);
    return () => {
      window.removeEventListener('focus', focus);
      document.removeEventListener('visibilitychange', focus);
    };
  }, []);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'k') {
        e.preventDefault();
        setNewChat(true);
      }
      if (e.key === 'Escape') {
        setTopMenu(false);
        setReply(null);
        setEdit(null);
      }
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, []);
  useEffect(() => {
    setReply(null);
    setEdit(null);
    setTopMenu(false);
    setMedia([]);
    setAtBottom(true);
  }, [chat.activeId]);
  useEffect(() => {
    let cancelled = false;
    if (chat.activeId)
      void api<Attachment[]>(`/api/conversations/${chat.activeId}/media`)
        .then((rows) => {
          if (!cancelled) setMedia(rows);
        })
        .catch(chat.report);
    return () => {
      cancelled = true;
    };
  }, [chat.activeId, mediaVersion, chat.report]);
  useEffect(() => {
    if (section === 'people')
      void api<User[]>(`/api/users?q=${encodeURIComponent(query)}`)
        .then(setPeople)
        .catch(chat.report);
  }, [section, query, chat.report]);
  useEffect(() => {
    for (const c of chat.conversations) {
      const latest = c.latest,
        own = c.members.find((p) => p.id === user.id);
      if (
        latest &&
        latest.sender_id !== user.id &&
        own &&
        own.last_delivered < latest.id &&
        (delivered.current[c.id] || 0) < latest.id
      ) {
        delivered.current[c.id] = latest.id;
        void post(`/api/conversations/${c.id}/receipt`, {
          message_id: latest.id,
          seen: false,
        }).catch(() => {
          delivered.current[c.id] = 0;
        });
      }
    }
  }, [chat.conversations, user.id]);
  useEffect(() => {
    if (!active || !atBottom || !document.hasFocus() || document.visibilityState !== 'visible')
      return;
    const latest = chat.messages.filter((m) => !m.pending).at(-1);
    if (latest && latest.id > active.last_read && (read.current[active.id] || 0) < latest.id) {
      read.current[active.id] = latest.id;
      void post(`/api/conversations/${active.id}/receipt`, {
        message_id: latest.id,
        seen: true,
      }).catch(() => {
        read.current[active.id] = 0;
      });
    }
  }, [active, chat.messages, focusVersion, atBottom]);
  const cancel = useCallback(() => {
    setReply(null);
    setEdit(null);
  }, []);
  async function updateConversation(c: Conversation, values: unknown) {
    try {
      await api(`/api/conversations/${c.id}`, { method: 'PATCH', body: JSON.stringify(values) });
      await chat.refreshConversations();
    } catch (err) {
      chat.report(err);
    }
  }
  function deleteConversation(c: Conversation) {
    setConfirm({
      title: 'Make a little room?',
      body: 'This conversation and its history will disappear from your inbox. The other participants will keep their copies. A new message will bring the conversation back.',
      action: async () => {
        await api(`/api/conversations/${c.id}`, { method: 'DELETE' });
        chat.setActiveId(null);
        await chat.refreshConversations();
      },
    });
  }
  function deleteMessage(m: Message, everyone: boolean) {
    setConfirm({
      title: everyone ? 'Take that message back?' : 'Delete this message?',
      body: everyone
        ? 'The message will be unsent for everyone. They may already have seen it.'
        : 'This message will disappear for you. Everyone else will keep their copy.',
      action: async () => {
        await api(`/api/messages/${m.id}?everyone=${everyone}`, { method: 'DELETE' });
        await chat.refreshMessages(m.conversation_id, [m.id]);
      },
    });
  }
  async function startDirect(u: User) {
    try {
      const c = await post<Conversation>('/api/conversations', { user_ids: [u.id] });
      await chat.refreshConversations();
      setSection('chats');
      chat.setActiveId(c.id);
    } catch (err) {
      chat.report(err);
    }
  }
  const filtered = chat.conversations
    .filter((c) => (section === 'archived' ? c.archived : !c.archived))
    .filter((c) =>
      filter === 'unread' ? c.unread > 0 : filter === 'groups' ? c.kind === 'group' : true,
    )
    .filter(
      (c) =>
        titleFor(c, user.id).toLowerCase().includes(query.toLowerCase()) ||
        c.latest?.text?.toLowerCase().includes(query.toLowerCase()),
    );
  const unread = chat.conversations.reduce((n, c) => n + (!c.muted ? c.unread : 0), 0);
  const typists = active
    ? Object.entries(chat.typing)
        .filter(([key]) => key.startsWith(active.id + ':'))
        .map(([, v]) => v.name.split(' ')[0])
    : [];
  return (
    <div className={`messenger-app ${active ? 'chat-open' : ''} ${showInfo ? 'info-open' : ''}`}>
      <nav className="app-rail" aria-label="Main navigation">
        <a className="rail-brand" href="/" aria-label="Ripple home">
          <Brand small />
        </a>
        <div className="rail-navigation">
          <button
            className={`rail-button ${section === 'chats' ? 'selected' : ''}`}
            aria-label="Chats"
            title="Chats"
            onClick={() => {
              setSection('chats');
              setFilter('all');
            }}
          >
            <MessageCircle size={23} />
            {unread > 0 && <i className="rail-unread" />}
          </button>
          <button
            className={`rail-button ${section === 'people' ? 'selected' : ''}`}
            aria-label="People"
            title="People"
            onClick={() => {
              setSection('people');
              setQuery('');
            }}
          >
            <Users size={23} />
          </button>
          <span className="rail-separator" />
          <button
            className={`rail-button ${section === 'archived' ? 'selected' : ''}`}
            aria-label="Archived conversations"
            title="Archived"
            onClick={() => {
              setSection('archived');
              setFilter('all');
            }}
          >
            <Archive size={22} />
          </button>
        </div>
        <div className="rail-bottom">
          <button
            className="rail-button theme-button"
            aria-label={dark ? 'Switch to light mode' : 'Switch to dark mode'}
            onClick={() => setDark(!dark)}
          >
            {dark ? <Sun size={21} /> : <Moon size={21} />}
          </button>
          <button
            className="rail-button"
            aria-label="Settings"
            title="Settings"
            onClick={() => setSettings(true)}
          >
            <SettingsIcon size={22} />
          </button>
          <button
            className="rail-profile"
            aria-label="Your profile"
            onClick={() => setSettings(true)}
          >
            <Avatar user={user} size={37} online />
          </button>
        </div>
      </nav>
      <aside className="conversation-sidebar">
        <header className="sidebar-heading">
          <div>
            <span className="eyebrow">YOUR EVERYDAY, TOGETHER</span>
            <h1>
              {section === 'people'
                ? 'Your people'
                : section === 'archived'
                  ? 'Tucked away'
                  : 'Messages'}
              <span className="heading-dot">.</span>
            </h1>
          </div>
          <IconButton
            label="New conversation"
            className="new-chat-button"
            onClick={() => setNewChat(true)}
          >
            <SquarePen size={20} />
          </IconButton>
        </header>
        <div className="sidebar-search search-field">
          <Search size={17} />
          <input
            aria-label="Search conversations"
            placeholder={section === 'people' ? 'Find your people' : 'Search your conversations'}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <span className="search-shortcut">⌘ K</span>
        </div>
        {section !== 'people' && (
          <div className="conversation-filters">
            <button className={filter === 'all' ? 'selected' : ''} onClick={() => setFilter('all')}>
              All messages {unread > 0 && <span>{unread}</span>}
            </button>
            <button
              className={filter === 'unread' ? 'selected' : ''}
              onClick={() => setFilter('unread')}
            >
              Unread
            </button>
            <button
              className={filter === 'groups' ? 'selected' : ''}
              onClick={() => setFilter('groups')}
            >
              Groups
            </button>
          </div>
        )}
        <div className="conversation-list">
          {!chat.ready ? (
            <div className="conversation-skeletons">
              {[1, 2, 3, 4, 5].map((i) => (
                <div key={i}>
                  <i />
                  <span>
                    <b />
                    <b />
                  </span>
                </div>
              ))}
            </div>
          ) : section === 'people' ? (
            <>
              <div className="list-section-title">
                A GOOD DAY TO SAY HELLO <span>{people.length}</span>
              </div>
              {people.map((u) => (
                <button
                  key={u.id}
                  className="conversation-row people-row"
                  onClick={() => void startDirect(u)}
                >
                  <Avatar user={u} size={48} online={u.online} />
                  <span className="conversation-copy">
                    <strong>{u.name}</strong>
                    <span>@{u.username}</span>
                  </span>
                  <ArrowUpRight size={17} />
                </button>
              ))}
              {!people.length && (
                <div className="sidebar-empty">
                  <Users size={28} />
                  <h3>Room for more people.</h3>
                  <p>Invite a friend to create an account, then find them here.</p>
                </div>
              )}
            </>
          ) : (
            <>
              {filtered.some((c) => c.pinned) && (
                <div className="list-section-title">
                  <Pin size={11} /> CLOSE AT HAND
                </div>
              )}
              {filtered.map((c, index) => {
                const p = personFor(c, user.id),
                  latest = c.latest;
                return (
                  <div key={c.id}>
                    {index > 0 && !!filtered[index - 1].pinned && !c.pinned && (
                      <div className="list-section-title recent-label">ALL CONVERSATIONS</div>
                    )}
                    <button
                      className={`conversation-row ${chat.activeId === c.id ? 'selected' : ''} ${c.unread ? 'has-unread' : ''}`}
                      onClick={() => {
                        chat.setActiveId(c.id);
                        setReply(null);
                        setEdit(null);
                      }}
                    >
                      <Avatar
                        user={p}
                        group={c.kind === 'group'}
                        size={49}
                        online={c.kind === 'direct' && p.online}
                      />
                      <span className="conversation-copy">
                        <span className="conversation-title">
                          <strong>{titleFor(c, user.id)}</strong>
                          <time>{latest ? shortTime(latest.created_at) : 'New'}</time>
                        </span>
                        <span className="conversation-preview">
                          <span>
                            {latest?.sender_id === user.id && !latest.deleted && (
                              <Check size={12} />
                            )}{' '}
                            {latest?.deleted
                              ? 'Message unsent'
                              : latest
                                ? `${latest.sender_id === user.id ? 'You: ' : ''}${latest.text || (latest.attachment_id ? 'Sent an attachment' : 'Say hello')}`
                                : 'This is the start of something good.'}
                          </span>
                          {c.unread > 0 ? (
                            <b className="unread-badge">{c.unread > 99 ? '99+' : c.unread}</b>
                          ) : c.muted ? (
                            <VolumeX size={13} />
                          ) : c.pinned ? (
                            <Pin size={12} />
                          ) : null}
                        </span>
                      </span>
                    </button>
                  </div>
                );
              })}
              {!filtered.length && (
                <div className="sidebar-empty">
                  <MessageCircle size={29} />
                  <h3>
                    {query
                      ? 'No conversations found.'
                      : section === 'archived'
                        ? 'Nothing tucked away.'
                        : filter === 'unread'
                          ? 'You’re all caught up.'
                          : 'Your people are waiting.'}
                  </h3>
                  <p>
                    {query
                      ? 'Try another name or message.'
                      : section === 'archived'
                        ? 'Archived conversations will live here.'
                        : 'A little hello is a lovely place to start.'}
                  </p>
                  {section === 'chats' && filter === 'all' && (
                    <button className="text-button" onClick={() => setNewChat(true)}>
                      Start a conversation <ArrowRight size={14} />
                    </button>
                  )}
                </div>
              )}
            </>
          )}
        </div>
        <div className="sidebar-footer">
          <span className={`connection-dot ${chat.status}`} />
          <span>
            {chat.status === 'online'
              ? 'All connected'
              : chat.status === 'connecting'
                ? 'Finding your connection…'
                : 'Offline · messages will wait'}
          </span>
          <span className="footer-flower">✳</span>
        </div>
      </aside>
      <main className="chat-main">
        {active && other ? (
          <>
            <header className="chat-header">
              <IconButton
                label="Back to conversations"
                className="mobile-back"
                onClick={() => chat.setActiveId(null)}
              >
                <ArrowLeft size={22} />
              </IconButton>
              <Avatar
                user={other}
                size={43}
                group={active.kind === 'group'}
                online={active.kind === 'direct' && other.online}
              />
              <button className="chat-heading-button" onClick={() => setShowInfo(!showInfo)}>
                <h2>{titleFor(active, user.id)}</h2>
                <span>
                  {active.kind === 'group' ? (
                    `${active.members.length} people · a little circle of your own`
                  ) : other.online ? (
                    <>
                      <i />
                      Active now
                    </>
                  ) : (
                    relativeTime(other.last_active)
                  )}
                </span>
              </button>
              <div className="chat-header-actions">
                <IconButton
                  label="Start voice call"
                  disabled={active.blocked || calls.busy}
                  onClick={() => {
                    const room = calls.available.find((c) => c.conversation_id === active.id);
                    if (room && !calls.call) void calls.join(room, false);
                    else void calls.start(active.id, 'voice');
                  }}
                >
                  <Phone size={20} />
                </IconButton>
                <IconButton
                  label="Start video call"
                  disabled={active.blocked || calls.busy}
                  onClick={() => {
                    const room = calls.available.find((c) => c.conversation_id === active.id);
                    if (room && !calls.call) void calls.join(room, true);
                    else void calls.start(active.id, 'video');
                  }}
                >
                  <Video size={21} />
                </IconButton>
                <IconButton label="Search this conversation" onClick={() => setSearch(true)}>
                  <Search size={20} />
                </IconButton>
                <IconButton
                  label="Conversation information"
                  active={showInfo}
                  onClick={() => setShowInfo(!showInfo)}
                >
                  <Info size={21} />
                </IconButton>
                <div className="header-more">
                  <IconButton
                    label="Conversation options"
                    active={topMenu}
                    onClick={() => setTopMenu(!topMenu)}
                  >
                    <MoreHorizontal size={23} />
                  </IconButton>
                  {topMenu && (
                    <div className="header-popover">
                      <button
                        onClick={() => {
                          void updateConversation(active, { pinned: !active.pinned });
                          setTopMenu(false);
                        }}
                      >
                        <Pin size={15} />
                        {active.pinned ? 'Unpin' : 'Pin'} conversation
                      </button>
                      <button
                        onClick={() => {
                          void updateConversation(active, { muted: !active.muted });
                          setTopMenu(false);
                        }}
                      >
                        <BellOff size={15} />
                        {active.muted ? 'Unmute' : 'Mute'} notifications
                      </button>
                      <button
                        onClick={() => {
                          void updateConversation(active, { archived: !active.archived });
                          setTopMenu(false);
                        }}
                      >
                        <Archive size={15} />
                        {active.archived ? 'Unarchive' : 'Archive'} conversation
                      </button>
                      <button
                        className="danger"
                        onClick={() => {
                          deleteConversation(active);
                          setTopMenu(false);
                        }}
                      >
                        <Trash2 size={15} />
                        Delete conversation
                      </button>
                    </div>
                  )}
                </div>
              </div>
            </header>
            <div className="chat-note">
              <span>✳</span> A little space for the big things and everything in between.
            </div>
            <MessageList
              onCall={(kind) => void calls.start(active.id, kind)}
              key={active.id + '-history'}
              conversation={active}
              messages={chat.messages}
              user={user}
              loading={chat.loadingMessages}
              hasMore={!!chat.hasMore}
              onOlder={() => chat.loadOlder(active.id).catch(chat.report)}
              onReply={(m) => {
                setReply(m);
                setEdit(null);
              }}
              onEdit={(m) => {
                setEdit(m);
                setReply(null);
              }}
              onForward={setForward}
              onDelete={deleteMessage}
              onReact={(m, e) => void chat.react(m, e)}
              onJump={(id) => void chat.jumpToMessage(active.id, id).catch(chat.report)}
              onRetry={chat.retryMessage}
              onAtBottom={setAtBottom}
            />
            <div className="typing-strip" aria-live="polite">
              {typists.length > 0 && (
                <>
                  <span className="typing-dots">
                    <i />
                    <i />
                    <i />
                  </span>
                  {typists.join(', ')} {typists.length > 1 ? 'are' : 'is'} typing
                </>
              )}
            </div>
            <Composer
              key={active.id + '-composer'}
              cid={active.id}
              disabled={active.blocked}
              reply={reply}
              edit={edit}
              onCancel={cancel}
              onSend={(value) => chat.send(active.id, value)}
              onEdited={() => void chat.refreshMessages(active.id).catch(chat.report)}
              report={chat.report}
              onArrowUp={() => {
                const last = chat.messages
                  .filter((m) => m.sender_id === user.id && !m.deleted && !m.pending)
                  .at(-1);
                if (last) setEdit(last);
              }}
            />
          </>
        ) : (
          <div className="welcome-state">
            <div className="welcome-top">
              <Brand />
              <span>LESS SCROLLING. MORE CONNECTING.</span>
            </div>
            <div className="welcome-center">
              <span className="eyebrow">
                HEY, {user.name.split(' ')[0].toUpperCase()} <span>☀</span>
              </span>
              <h2>
                A little hello.
                <br />A lot of <em>possibility.</em>
              </h2>
              <p>
                Your favorite people are just a message away.
                <br />
                Make a little time for what matters.
              </p>
              <button className="primary-button" onClick={() => setNewChat(true)}>
                Start a conversation <ArrowUpRight size={19} />
              </button>
              <EmptyArt />
            </div>
            <div className="welcome-bottom">
              <span>◈</span> Private conversations. Real connections.
            </div>
          </div>
        )}
      </main>
      {active && other && showInfo && (
        <aside className="info-panel">
          <div className="info-heading">
            <span>THE LITTLE DETAILS</span>
            <IconButton label="Close conversation information" onClick={() => setShowInfo(false)}>
              <X size={17} />
            </IconButton>
          </div>
          <div className="info-profile">
            <Avatar
              user={other}
              group={active.kind === 'group'}
              size={83}
              online={active.kind === 'direct' && other.online}
            />
            <h2>{titleFor(active, user.id)}</h2>
            <p>{active.kind === 'group' ? 'A good little circle.' : `@${other.username}`}</p>
            {active.kind === 'direct' && other.bio && <blockquote>{other.bio}</blockquote>}
            <div className="info-quick-actions">
              <button onClick={() => void updateConversation(active, { muted: !active.muted })}>
                <span>{active.muted ? <BellOff size={19} /> : <Bell size={19} />}</span>
                {active.muted ? 'Unmute' : 'Mute'}
              </button>
              <button onClick={() => setSearch(true)}>
                <span>
                  <Search size={19} />
                </span>
                Search
              </button>
              <button onClick={() => void updateConversation(active, { pinned: !active.pinned })}>
                <span>
                  <Pin size={18} fill={active.pinned ? 'currentColor' : 'none'} />
                </span>
                {active.pinned ? 'Unpin' : 'Pin'}
              </button>
            </div>
          </div>
          <div className="info-content">
            <div className="info-section">
              <button
                className="info-section-heading"
                onClick={() => setMembersExpanded(!membersExpanded)}
              >
                <span>
                  {active.kind === 'group' ? 'People in this circle' : 'About this conversation'}
                </span>
                {membersExpanded ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
              </button>
              {membersExpanded && (
                <div className="info-members">
                  {active.members.map((p) => (
                    <div key={p.id}>
                      <Avatar user={p} size={30} />
                      <span>
                        {p.name}
                        {p.id === user.id ? ' (you)' : ''}
                        <small>{p.role === 'admin' ? 'Group creator' : `@${p.username}`}</small>
                      </span>
                      {active.kind === 'group' &&
                        active.created_by === user.id &&
                        p.id !== user.id && (
                          <button
                            title="Remove participant"
                            onClick={() =>
                              setConfirm({
                                title: `Remove ${p.name.split(' ')[0]}?`,
                                body: 'They will lose access to this group and its attachments.',
                                action: async () => {
                                  await api(`/api/conversations/${active.id}/members/${p.id}`, {
                                    method: 'DELETE',
                                  });
                                  await chat.refreshConversations();
                                },
                              })
                            }
                          >
                            <X size={14} />
                          </button>
                        )}
                    </div>
                  ))}
                  {active.kind === 'group' && active.created_by === user.id && (
                    <button className="add-people" onClick={() => setAddTo(active.id)}>
                      <UserPlus size={16} />
                      Add someone
                    </button>
                  )}
                  {active.kind === 'group' && active.created_by === user.id && (
                    <RenameGroup
                      conversation={active}
                      onRename={(name) => void updateConversation(active, { name })}
                    />
                  )}
                </div>
              )}
            </div>
            <div className="info-section">
              <button
                className="info-section-heading"
                onClick={() => setMediaExpanded(!mediaExpanded)}
              >
                <span>
                  Shared moments <small>{media.length}</small>
                </span>
                {mediaExpanded ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
              </button>
              {mediaExpanded && (
                <>
                  {media.some((m) => m.mime.startsWith('image/')) ? (
                    <div className="shared-media-grid">
                      {media
                        .filter((m) => m.mime.startsWith('image/'))
                        .slice(0, 9)
                        .map((m) => (
                          <a
                            key={`${m.id}:${m.message_id}`}
                            href={attachmentUrl(m.id)}
                            target="_blank"
                            rel="noreferrer"
                            title={m.name}
                          >
                            <img src={attachmentUrl(m.id)} alt={m.name} />
                          </a>
                        ))}
                    </div>
                  ) : (
                    <div className="shared-empty">
                      <ImageIcon size={22} />
                      <span>
                        A place for your shared moments.
                        <br />
                        Send a photo to start the collection.
                      </span>
                    </div>
                  )}
                  {media
                    .filter((m) => !m.mime.startsWith('image/'))
                    .slice(0, 8)
                    .map((m) => (
                      <a
                        className="shared-file"
                        href={attachmentUrl(m.id, true)}
                        key={`${m.id}:${m.message_id}`}
                        target="_blank"
                        rel="noreferrer"
                      >
                        <FileText size={18} />
                        <span>{m.name}</span>
                        <ArrowUpRight size={13} />
                      </a>
                    ))}
                </>
              )}
            </div>
            <div className="info-section info-settings">
              <h4 className="section-label">MAKE IT YOURS</h4>
              <button
                onClick={() => void updateConversation(active, { archived: !active.archived })}
              >
                <Archive size={17} />
                {active.archived ? 'Bring back to inbox' : 'Archive conversation'}
              </button>
              {active.kind === 'direct' && (
                <button
                  onClick={() =>
                    setConfirm({
                      title: active.blocked
                        ? 'Unblock this person?'
                        : `Block ${other.name.split(' ')[0]}?`,
                      body: active.blocked
                        ? 'You will be able to message one another again if neither person has a block in place.'
                        : 'You will no longer be able to send direct messages to one another.',
                      action: async () => {
                        await api(`/api/blocks/${other.id}`, {
                          method: active.blocked ? 'DELETE' : 'POST',
                        });
                        await chat.refreshConversations();
                      },
                    })
                  }
                >
                  <Shield size={17} />
                  {active.blocked ? 'Unblock person' : 'Block person'}
                </button>
              )}
              {active.kind === 'group' && active.created_by !== user.id && (
                <button
                  onClick={() =>
                    setConfirm({
                      title: 'Leave this circle?',
                      body: 'You will lose access to this group’s conversation history.',
                      action: async () => {
                        await api(`/api/conversations/${active.id}/members/${user.id}`, {
                          method: 'DELETE',
                        });
                        chat.setActiveId(null);
                        await chat.refreshConversations();
                      },
                    })
                  }
                >
                  <LogOut size={17} />
                  Leave group
                </button>
              )}
              <button className="danger" onClick={() => deleteConversation(active)}>
                <Trash2 size={17} />
                Delete conversation
              </button>
            </div>
          </div>
          <div className="info-bottom">
            <span className="little-flower">✳</span>
            <p>
              Little moments.
              <br />
              <em>Lasting connections.</em>
            </p>
          </div>
        </aside>
      )}
      {newChat && (
        <NewConversation
          onClose={() => setNewChat(false)}
          onCreated={(c) => {
            setNewChat(false);
            void chat.refreshConversations().then(() => {
              if (c) {
                chat.setActiveId(c.id);
                setSection('chats');
              }
            });
          }}
        />
      )}
      {addTo && (
        <NewConversation
          addTo={addTo}
          onClose={() => setAddTo(undefined)}
          onCreated={() => {
            setAddTo(undefined);
            void chat.refreshConversations();
          }}
        />
      )}
      {settings && (
        <Settings
          user={user}
          onUpdate={(u) => {
            onUpdate(u);
            void chat.refreshConversations();
          }}
          onClose={() => setSettings(false)}
          onLogout={() => {
            void calls.leave().finally(onLogout);
          }}
          dark={dark}
          setDark={setDark}
        />
      )}
      {forward && (
        <Modal
          title="Pass a little something along"
          subtitle="Choose a conversation to forward this message to."
          onClose={() => setForward(null)}
        >
          <div className="forward-preview">
            {forward.text || forward.attachment?.name || 'Attachment'}
          </div>
          <div className="people-list">
            {chat.conversations
              .filter((c) => !c.blocked)
              .map((c) => (
                <button
                  className="person-row"
                  key={c.id}
                  onClick={() => {
                    chat.send(c.id, {
                      text: forward.text,
                      forward_id: forward.id,
                      attachment: forward.attachment || undefined,
                    });
                    setForward(null);
                    chat.setActiveId(c.id);
                  }}
                >
                  <Avatar user={personFor(c, user.id)} group={c.kind === 'group'} size={40} />
                  <strong>{titleFor(c, user.id)}</strong>
                  <ArrowRight size={16} />
                </button>
              ))}
          </div>
        </Modal>
      )}
      {search && active && (
        <SearchMessages
          conversation={active}
          onClose={() => setSearch(false)}
          onJump={(id) => {
            setSearch(false);
            void chat.jumpToMessage(active.id, id).catch(chat.report);
          }}
        />
      )}
      {confirm && (
        <ConfirmDialog value={confirm} onClose={() => setConfirm(null)} report={chat.report} />
      )}
      {chat.error && (
        <div className="connection-toast" role="alert">
          <span>{chat.error}</span>
          <button onClick={() => chat.setError('')} aria-label="Dismiss error">
            <X size={17} />
          </button>
        </div>
      )}
      <CallPanel calls={calls} user={user} onOpenChat={chat.setActiveId} />
    </div>
  );
}
function shortTime(time: number) {
  const d = new Date(time);
  return d.toDateString() === new Date().toDateString()
    ? clockTime(time)
    : d.toLocaleDateString([], { month: 'short', day: 'numeric' });
}
function RenameGroup({
  conversation,
  onRename,
}: {
  conversation: Conversation;
  onRename: (name: string) => void;
}) {
  const [editing, setEditing] = useState(false),
    [name, setName] = useState(conversation.name);
  return editing ? (
    <form
      className="rename-group"
      onSubmit={(e) => {
        e.preventDefault();
        onRename(name);
        setEditing(false);
      }}
    >
      <input
        aria-label="Group name"
        value={name}
        onChange={(e) => setName(e.target.value)}
        autoFocus
        maxLength={80}
        required
      />
      <button aria-label="Save group name">
        <Check size={16} />
      </button>
    </form>
  ) : (
    <button className="text-button rename-link" onClick={() => setEditing(true)}>
      Rename group
    </button>
  );
}
function ConfirmDialog({
  value,
  onClose,
  report,
}: {
  value: { title: string; body: string; action: () => Promise<void> };
  onClose: () => void;
  report: (e: unknown) => void;
}) {
  const [busy, setBusy] = useState(false);
  return (
    <Modal title={value.title} onClose={onClose}>
      <p className="confirm-copy">{value.body}</p>
      <div className="confirm-actions">
        <button className="secondary-button" autoFocus onClick={onClose}>
          Keep it as is
        </button>
        <button
          className="primary-button destructive"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            try {
              await value.action();
              onClose();
            } catch (err) {
              report(err);
            } finally {
              setBusy(false);
            }
          }}
        >
          {busy ? <LoaderCircle className="spin" size={17} /> : 'Yes, go ahead'}
        </button>
      </div>
    </Modal>
  );
}
function SearchMessages({
  conversation,
  onClose,
  onJump,
}: {
  conversation: Conversation;
  onClose: () => void;
  onJump: (id: number) => void;
}) {
  const [query, setQuery] = useState(''),
    [results, setResults] = useState<Message[]>([]),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  useEffect(() => {
    let cancelled = false;
    if (!query.trim()) {
      setResults([]);
      return;
    }
    setBusy(true);
    const timer = setTimeout(() => {
      void api<{ messages: Message[] }>(
        `/api/conversations/${conversation.id}/messages?q=${encodeURIComponent(query)}&limit=99`,
      )
        .then((data) => {
          if (!cancelled) setResults(data.messages.reverse());
        })
        .catch((err) => {
          if (!cancelled) setError(err.message);
        })
        .finally(() => {
          if (!cancelled) setBusy(false);
        });
    }, 220);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [query, conversation.id]);
  return (
    <Modal
      title="Find a little something"
      subtitle="Search the words you’ve shared."
      onClose={onClose}
    >
      <div className="search-field">
        <Search size={18} />
        <input
          autoFocus
          aria-label="Search messages"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search this conversation…"
        />
      </div>
      <div className="search-results">
        {busy ? (
          <LoaderCircle className="spin" size={22} />
        ) : (
          results.map((m) => (
            <button key={m.id} onClick={() => onJump(m.id)}>
              <div>
                <strong>
                  {conversation.members.find((p) => p.id === m.sender_id)?.name || 'Former member'}
                </strong>
                <time>{new Date(m.created_at).toLocaleDateString()}</time>
              </div>
              <p>{m.text}</p>
            </button>
          ))
        )}
        {!busy && query && !results.length && (
          <p className="small-empty">No messages found. Try a different word.</p>
        )}
        {!query && <p className="small-empty">A word, a plan, a favorite memory…</p>}
        {error && <p className="form-error">{error}</p>}
      </div>
    </Modal>
  );
}
