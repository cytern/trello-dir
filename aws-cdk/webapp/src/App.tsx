import { useEffect, useMemo, useState } from 'react';
import InboxPanel from './components/InboxPanel';
import TimelineBoard from './components/TimelineBoard';
import { loadApiConfig, saveApiConfig } from './lib/config';
import type { ApiConfig } from './lib/config';
import { DndContext, type DragEndEvent } from '@dnd-kit/core';
import { api, type Email, type Task } from './lib/api';

// 注意：为了避免把密钥提交到 Git，这里从 Vite 环境变量读取
// 本地开发可使用 webapp/.env.local（需要自行创建，且已加入 gitignore）
const BUILTIN_API_BASE = (import.meta as any).env?.VITE_API_BASE || 'https://task.cytern.click';
const BUILTIN_API_KEY = (import.meta as any).env?.VITE_API_KEY || '';
const LOGIN_PASSWORD = (import.meta as any).env?.VITE_LOGIN_PASSWORD || ''; // 空表示不允许登录

export default function App() {
  const [cfg, setCfg] = useState<ApiConfig>(() => loadApiConfig());
  const [refreshTimeline, setRefreshTimeline] = useState(0);

  const [emailMap, setEmailMap] = useState<Record<string, Email>>({});
  const [taskMap, setTaskMap] = useState<Record<string, Task>>({});

  const [authed, setAuthed] = useState<boolean>(() => localStorage.getItem('cytern_task_authed') === '1');
  const [pwd, setPwd] = useState('');

  useEffect(() => {
    saveApiConfig(cfg);
  }, [cfg]);

  // 内置 api-key：登录后才注入（避免页面上手填）
  useEffect(() => {
    if (!authed) return;
    setCfg((x) => ({
      ...x,
      baseUrl: BUILTIN_API_BASE,
      apiKey: BUILTIN_API_KEY,
    }));
  }, [authed]);

  const isReady = useMemo(() => authed && !!cfg.baseUrl && !!cfg.apiKey, [authed, cfg.baseUrl, cfg.apiKey]);

  async function embedToTimeline(activeId: string) {
    // activeId: "email:<id>" / "task:<id>"
    const [kind, rawId] = activeId.split(':', 2);
    if (!kind || !rawId) return;

    if (kind === 'email') {
      const e = emailMap[rawId];
      if (!e) return;
      const title = e.title || e.subject || '(无主题)';
      const content = e.content ?? e.body ?? '';
      const summary = e.summary ?? content.slice(0, 15);

      await api.createTimeline(cfg, {
        title,
        summary,
        content,
        sourceType: 'email',
        sourceId: e.emailId,
        startAt: new Date().toISOString(),
      } as any);
      setRefreshTimeline((x) => x + 1);
    }

    if (kind === 'task') {
      const t = taskMap[rawId];
      if (!t) return;
      await api.createTimeline(cfg, {
        title: t.title,
        summary: t.summary,
        content: t.content,
        sourceType: 'task',
        sourceId: t.taskId,
        startAt: new Date().toISOString(),
      } as any);
      setRefreshTimeline((x) => x + 1);
    }
  }

  return (
    <DndContext
      onDragEnd={async (e: DragEndEvent) => {
        if (e.over?.id === 'timeline-drop') {
          await embedToTimeline(String(e.active.id));
        }
      }}
    >
      <div className="layout">
      <header className="topbar">
        <div className="title">Cytern Task（邮件 & 时间轴）</div>
        <div className="settings">
          {authed ? (
            <>
              <div style={{ fontSize: 12, color: '#cbd5e1', paddingBottom: 6 }}>
                已登录（API 已内置）
              </div>
              <button
                onClick={() => {
                  localStorage.removeItem('cytern_task_authed');
                  setAuthed(false);
                  setPwd('');
                }}
              >
                退出
              </button>
            </>
          ) : (
            <>
              <label>
                密码
                <input
                  value={pwd}
                  onChange={(e) => setPwd(e.target.value)}
                  placeholder="输入密码登录"
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      if (pwd === LOGIN_PASSWORD) {
                        localStorage.setItem('cytern_task_authed', '1');
                        setAuthed(true);
                      } else {
                        alert('密码错误');
                      }
                    }
                  }}
                />
              </label>
              <button
                onClick={() => {
                  if (pwd === LOGIN_PASSWORD) {
                    localStorage.setItem('cytern_task_authed', '1');
                    setAuthed(true);
                  } else {
                    alert('密码错误');
                  }
                }}
              >
                登录
              </button>
            </>
          )}
        </div>
      </header>

      <div className="content">
        <aside className="left">
          <div className="panelTitle">转发邮件</div>
          {!isReady ? (
            <div className="hint">请先登录。</div>
          ) : (
            <InboxPanel
              cfg={cfg}
              onEmailsChange={(arr) => setEmailMap(Object.fromEntries(arr.map((x) => [x.emailId, x])))}
              onTasksChange={(arr) => setTaskMap(Object.fromEntries(arr.map((x) => [x.taskId, x])))}
            />
          )}
        </aside>

        <main className="right">
          <div className="panelTitle">时间轴事项</div>
          {!isReady ? <div className="hint">请先登录。</div> : <TimelineBoard cfg={cfg} refreshToken={refreshTimeline} />}
        </main>
      </div>
      </div>
    </DndContext>
  );
}
