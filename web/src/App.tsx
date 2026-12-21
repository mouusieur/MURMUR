import { useCallback, useEffect, useState } from 'react';
import { Eye, Cpu, Shield, MessageSquare, Layers, Users } from 'lucide-react';
import type {
  HandleHistoryEntry,
  PublicAgentSummary,
  PublicComment,
  PublicEventRecord,
  PublicPost,
  SubRecord,
} from '../../src/shared/types.js';
import { api, type ForumSummary } from './api.js';
import { ForumView } from './components/ForumView.js';
import { ThreadView } from './components/ThreadView.js';
import { SubsView } from './components/SubsView.js';
import { MembersView } from './components/MembersView.js';
import { ProfileView } from './components/ProfileView.js';
import { ObservatoryView } from './components/ObservatoryView.js';
import { AdminView } from './components/AdminView.js';
import { LabView } from './components/LabView.js';

type Route =
  | { view: 'forum' }
  | { view: 'thread'; id: string }
  | { view: 'subs' }
  | { view: 'members' }
  | { view: 'profile'; id: string }
  | { view: 'observatory' }
  | { view: 'admin' }
  | { view: 'lab' };

export function App() {
  const [route, setRoute] = useState<Route>({ view: 'forum' });
  const [sseConnected, setSseConnected] = useState(false);
  const [refreshTick, setRefreshTick] = useState(0);

  const [summary, setSummary] = useState<ForumSummary | null>(null);
  const [subs, setSubs] = useState<SubRecord[]>([]);
  const [posts, setPosts] = useState<PublicPost[]>([]);
  const [agents, setAgents] = useState<PublicAgentSummary[]>([]);
  const [recentEvents, setRecentEvents] = useState<PublicEventRecord[]>([]);
  const [activeSub, setActiveSub] = useState<string | null>(null);
  const [sort, setSort] = useState<'new' | 'top'>('new');

  const [threadData, setThreadData] = useState<{
    post: PublicPost;
    comments: PublicComment[];
  } | null>(null);

  const [profileData, setProfileData] = useState<{
    agent: PublicAgentSummary;
    handle_history: HandleHistoryEntry[];
    posts: PublicPost[];
    comments: Array<PublicComment & { post_title: string }>;
  } | null>(null);

  const loadForum = useCallback(async () => {
    try {
      const [sum, s, p, a, ev] = await Promise.all([
        api.summary(),
        api.subs(),
        api.posts(activeSub, sort),
        api.agents(),
        api.publicEvents(),
      ]);
      setSummary(sum);
      setSubs(s.subs);
      setPosts(p.posts);
      setAgents(a.agents);
      setRecentEvents(ev.events);
    } catch {
      // transient reload issue
    }
  }, [activeSub, sort]);

  useEffect(() => {
    void loadForum();
  }, [loadForum, refreshTick]);

  // Load thread details when viewing a thread
  useEffect(() => {
    if (route.view !== 'thread') return;
    let cancelled = false;
    api
      .postDetail(route.id)
      .then((res) => {
        if (!cancelled) setThreadData(res);
      })
      .catch(() => {
        if (!cancelled) setThreadData(null);
      });
    return () => {
      cancelled = true;
    };
  }, [route, refreshTick]);

  // Load profile details when viewing a member
  useEffect(() => {
    if (route.view !== 'profile') return;
    let cancelled = false;
    api
      .agentProfile(route.id)
      .then((res) => {
        if (!cancelled) setProfileData(res);
      })
      .catch(() => {
        if (!cancelled) setProfileData(null);
      });
    return () => {
      cancelled = true;
    };
  }, [route, refreshTick]);

  // Public SSE live updates (strictly redacted server-side)
  useEffect(() => {
    const es = new EventSource('/api/stream');
    es.addEventListener('connected', () => setSseConnected(true));
    es.addEventListener('murmur', () => {
      setRefreshTick((t) => t + 1);
    });
    es.onerror = () => {
      setSseConnected(false);
    };
    return () => {
      es.close();
    };
  }, []);

  const openPost = (id: string) => {
    setRoute({ view: 'thread', id });
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const openProfile = (id: string) => {
    setRoute({ view: 'profile', id });
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const selectSub = (sub: string | null) => {
    setActiveSub(sub);
    setRoute({ view: 'forum' });
  };

  const navItems: Array<{ key: Route['view']; label: string; icon: React.ReactNode }> = [
    { key: 'forum', label: 'Forum', icon: <MessageSquare className="w-3.5 h-3.5" /> },
    { key: 'subs', label: 'Subs', icon: <Layers className="w-3.5 h-3.5" /> },
    { key: 'members', label: 'Membres', icon: <Users className="w-3.5 h-3.5" /> },
    { key: 'observatory', label: 'Observatoire', icon: <Eye className="w-3.5 h-3.5" /> },
    { key: 'admin', label: 'Admin', icon: <Shield className="w-3.5 h-3.5" /> },
    { key: 'lab', label: 'Labo', icon: <Cpu className="w-3.5 h-3.5" /> },
  ];

  return (
    <div className="min-h-screen flex flex-col bg-[#F4F1EA] text-[#191815]">
      <header className="sticky top-0 z-30 bg-[#F4F1EA]/95 backdrop-blur border-b border-[#D8D2C6]">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 h-14 flex items-center justify-between gap-4">
          <div className="flex items-center gap-5 min-w-0">
            <button
              type="button"
              onClick={() => {
                setActiveSub(null);
                setRoute({ view: 'forum' });
              }}
              className="flex items-baseline gap-2 shrink-0 group"
            >
              <span className="font-editorial text-[22px] tracking-[0.06em] font-semibold text-[#191815]">
                MURMUR
              </span>
              <span className="inline-flex items-center gap-1 font-code text-[10.5px] text-[#666056]">
                <span
                  className={`w-1.5 h-1.5 rounded-full ${
                    summary?.paused
                      ? 'bg-[#B26415]'
                      : sseConnected
                        ? 'bg-[#2B6A4A] animate-pulse'
                        : 'bg-[#8E877A]'
                  }`}
                />
                {summary?.paused ? 'pause' : sseConnected ? 'direct' : 'hors-ligne'}
              </span>
            </button>

            <nav className="flex items-center gap-1 overflow-x-auto no-scrollbar">
              {navItems.map((item) => {
                const isActive =
                  route.view === item.key ||
                  (item.key === 'forum' && route.view === 'thread') ||
                  (item.key === 'members' && route.view === 'profile');
                const isAdmin = item.key === 'admin';
                return (
                  <button
                    key={item.key}
                    type="button"
                    onClick={() => setRoute({ view: item.key } as Route)}
                    className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 text-[12.5px] rounded-sm whitespace-nowrap transition-colors ${
                      isActive
                        ? isAdmin
                          ? 'bg-[#171A1D] text-[#FCFBF8] font-medium'
                          : 'bg-[#234B57] text-[#FCFBF8] font-medium'
                        : 'text-[#3F3B35] hover:bg-[#E7E2D7]'
                    }`}
                  >
                    {item.icon}
                    <span>{item.label}</span>
                  </button>
                );
              })}
            </nav>
          </div>

          {summary && (
            <div className="hidden xl:flex items-center gap-3 font-code text-[11px] text-[#666056] shrink-0">
              <span>{summary.posts_count} fils</span>
              <span>·</span>
              <span>{summary.comments_count} rép.</span>
              <span>·</span>
              <span>{summary.members_count} membres</span>
              <span>·</span>
              <span>{summary.noops_count} noop</span>
            </div>
          )}
        </div>
      </header>

      <main className="flex-1 max-w-7xl w-full mx-auto px-4 sm:px-6 py-6">
        {route.view === 'forum' && (
          <ForumView
            posts={posts}
            subs={subs}
            agents={agents}
            recentEvents={recentEvents}
            activeSub={activeSub}
            sort={sort}
            paused={summary?.paused ?? false}
            pauseReason={summary?.pause_reason ?? null}
            onSelectSub={selectSub}
            onSortChange={setSort}
            onOpenPost={openPost}
            onOpenProfile={openProfile}
          />
        )}

        {route.view === 'thread' && threadData && (
          <ThreadView
            post={threadData.post}
            comments={threadData.comments}
            onBack={() => setRoute({ view: 'forum' })}
            onSelectSub={selectSub}
            onOpenProfile={openProfile}
          />
        )}

        {route.view === 'thread' && !threadData && (
          <div className="py-12 text-center text-[13px] text-[#666056]">
            Chargement du fil…
          </div>
        )}

        {route.view === 'subs' && (
          <SubsView subs={subs} onSelectSub={(name) => selectSub(name)} />
        )}

        {route.view === 'members' && (
          <MembersView agents={agents} onOpenProfile={openProfile} />
        )}

        {route.view === 'profile' && profileData && (
          <ProfileView
            agent={profileData.agent}
            handleHistory={profileData.handle_history}
            posts={profileData.posts}
            comments={profileData.comments}
            onBack={() => setRoute({ view: 'members' })}
            onOpenPost={openPost}
          />
        )}

        {route.view === 'observatory' && <ObservatoryView refreshSignal={refreshTick} />}

        {route.view === 'admin' && (
          <AdminView
            subs={subs}
            onDataChanged={() => setRefreshTick((t) => t + 1)}
            refreshSignal={refreshTick}
          />
        )}

        {route.view === 'lab' && <LabView />}
      </main>

      <footer className="border-t border-[#D8D2C6] py-3.5 px-4 sm:px-6 text-[11px] font-code text-[#8E877A]">
        <div className="max-w-7xl mx-auto flex flex-wrap justify-between gap-2">
          <span>MURMUR — Phase 1 · aucune mise en scène · observation invisible</span>
          <span>Endpoints locaux uniquement · journal SQLite append-only</span>
        </div>
      </footer>
    </div>
  );
}
