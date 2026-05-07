import { useEffect, useState } from 'react';
import { api, type Email, type Task } from '../lib/api';
import type { ApiConfig } from '../lib/config';
import DetailModal from './DetailModal';
import { useDraggable } from '@dnd-kit/core';
import dayjs from 'dayjs';

export default function InboxPanel({
  cfg,
  onEmailsChange,
  onTasksChange,
}: {
  cfg: ApiConfig;
  onEmailsChange: (emails: Email[]) => void;
  onTasksChange: (tasks: Task[]) => void;
}) {
  // 邮件
  const [emails, setEmails] = useState<Email[]>([]);
  const [emailNext, setEmailNext] = useState<string | null>(null);
  const [emailQ, setEmailQ] = useState('');

  // 任务
  const [tasks, setTasks] = useState<Task[]>([]);
  const [taskNext, setTaskNext] = useState<string | null>(null);
  const [taskQ, setTaskQ] = useState('');

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // 新建任务
  const [newTitle, setNewTitle] = useState('');
  const [newContent, setNewContent] = useState('');

  // 详情弹窗（邮件/任务通用）
  const [detailOpen, setDetailOpen] = useState(false);
  const [detailType, setDetailType] = useState<'email' | 'task'>('email');
  const [detailTitle, setDetailTitle] = useState('');
  const [detailSummary, setDetailSummary] = useState('');
  const [detailContent, setDetailContent] = useState('');
  const [detailNotes, setDetailNotes] = useState('');
  const [detailId, setDetailId] = useState<string>('');

  useEffect(() => {
    onEmailsChange(emails);
  }, [emails]);
  useEffect(() => {
    onTasksChange(tasks);
  }, [tasks]);

  async function loadEmails(reset: boolean) {
    setLoading(true);
    setError(null);
    try {
      const res = await api.listEmails(cfg, { limit: 20, nextToken: reset ? null : emailNext, q: emailQ.trim() || undefined });
      setEmails((prev) => (reset ? res.items : [...prev, ...res.items]));
      setEmailNext(res.nextToken);
    } catch (e: any) {
      setError(String(e?.message ?? e));
    } finally {
      setLoading(false);
    }
  }

  async function loadTasks(reset: boolean) {
    setLoading(true);
    setError(null);
    try {
      const res = await api.listTasks(cfg, { limit: 20, nextToken: reset ? null : taskNext, q: taskQ.trim() || undefined });
      setTasks((prev) => (reset ? res.items : [...prev, ...res.items]));
      setTaskNext(res.nextToken);
    } catch (e: any) {
      setError(String(e?.message ?? e));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadEmails(true);
    loadTasks(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cfg.baseUrl, cfg.apiKey]);

  async function createTask() {
    if (!newTitle.trim() || !newContent.trim()) return;
    await api.createTask(cfg, { title: newTitle.trim(), content: newContent });
    setNewTitle('');
    setNewContent('');
    await loadTasks(true);
  }

  async function openEmail(emailId: string) {
    const full = await api.getEmail(cfg, emailId);
    const title = full.title || full.subject || '(无主题)';
    const content = full.content ?? full.body ?? '';
    const summary = full.summary ?? content.slice(0, 15);

    setDetailType('email');
    setDetailId(emailId);
    setDetailTitle(title);
    setDetailSummary(summary);
    setDetailContent(content);
    setDetailNotes(String(full.notes ?? ''));
    setDetailOpen(true);
  }

  async function openTask(task: Task) {
    setDetailType('task');
    setDetailId(task.taskId);
    setDetailTitle(task.title);
    setDetailSummary(task.summary);
    setDetailContent(task.content);
    setDetailNotes(String(task.notes ?? ''));
    setDetailOpen(true);
  }

  async function saveDetailNotes() {
    if (detailType === 'email') {
      await api.updateEmail(cfg, detailId, { notes: detailNotes });
      await loadEmails(true);
    } else {
      await api.updateTask(cfg, detailId, { notes: detailNotes });
      await loadTasks(true);
    }
  }

  return (
    <div>
      {error && <div className="error">加载失败：{error}</div>}

      <div className="panelTitle" style={{ marginTop: 4 }}>
        新建任务项
      </div>
      <div className="row form">
        <input value={newTitle} onChange={(e) => setNewTitle(e.target.value)} placeholder="标题" style={{ flex: 1 }} />
        <button onClick={createTask}>创建</button>
      </div>
      <textarea className="textarea" value={newContent} onChange={(e) => setNewContent(e.target.value)} placeholder="内容（会自动生成摘要）" />

      <div className="panelTitle" style={{ marginTop: 14 }}>
        任务
      </div>
      <div className="row">
        <input value={taskQ} onChange={(e) => setTaskQ(e.target.value)} placeholder="搜索任务（title/summary/content）" />
        <button onClick={() => loadTasks(true)} disabled={loading}>
          搜索
        </button>
      </div>
      {tasks.map((t) => (
        <DraggableCard
          key={t.taskId}
          id={`task:${t.taskId}`}
          title={t.title}
          summary={t.summary}
          meta={t.createdAt ? dayjs(t.createdAt).format('MM-DD HH:mm') : ''}
          onOpen={() => openTask(t)}
        />
      ))}
      <div className="row">
        <button onClick={() => loadTasks(false)} disabled={loading || !taskNext}>
          {taskNext ? '加载更多任务' : '没有更多'}
        </button>
      </div>

      <div className="panelTitle" style={{ marginTop: 14 }}>
        邮件
      </div>
      <div className="row">
        <input value={emailQ} onChange={(e) => setEmailQ(e.target.value)} placeholder="搜索邮件（subject/body/from）" />
        <button onClick={() => loadEmails(true)} disabled={loading}>
          搜索
        </button>
      </div>
      {emails.map((m) => {
        const title = m.title || m.subject || '(无主题)';
        const content = m.content ?? m.body ?? '';
        const summary = m.summary ?? content.slice(0, 15);
        return (
          <DraggableCard
            key={m.emailId}
            id={`email:${m.emailId}`}
            title={title}
            summary={summary}
            meta={m.createdAt ? dayjs(m.createdAt).format('MM-DD HH:mm') : ''}
            onOpen={() => openEmail(m.emailId)}
          />
        );
      })}
      <div className="row">
        <button onClick={() => loadEmails(false)} disabled={loading || !emailNext}>
          {emailNext ? '加载更多邮件' : '没有更多'}
        </button>
      </div>

      <DetailModal title={detailTitle} open={detailOpen} onClose={() => setDetailOpen(false)}>
        <div style={{ marginBottom: 10, color: '#94a3b8' }}>
          <div>标题：{detailTitle}</div>
          <div>摘要：{detailSummary}</div>
        </div>
        <div style={{ whiteSpace: 'pre-wrap', marginBottom: 12 }}>{detailContent}</div>
        <div style={{ marginBottom: 6, fontWeight: 700 }}>详情备注（可写任何文字）</div>
        <textarea className="textarea" value={detailNotes} onChange={(e) => setDetailNotes(e.target.value)} />
        <div style={{ marginTop: 10 }}>
          <button onClick={saveDetailNotes}>保存备注</button>
        </div>
      </DetailModal>
    </div>
  );
}

function DraggableCard({
  id,
  title,
  summary,
  meta,
  onOpen,
}: {
  id: string;
  title: string;
  summary: string;
  meta: string;
  onOpen: () => void;
}) {
  const { attributes, listeners, setNodeRef, transform, isDragging } = useDraggable({ id });
  const style: React.CSSProperties = {
    transform: transform ? `translate3d(${transform.x}px, ${transform.y}px, 0)` : undefined,
    opacity: isDragging ? 0.7 : 1,
  };

  return (
    <div ref={setNodeRef} style={style} className="emailRow">
      <div className="emailSubject">{title}</div>
      <div className="emailMeta">
        <span>{summary}</span>
        <span>{meta}</span>
      </div>
      <div style={{ marginTop: 8, display: 'flex', gap: 8 }}>
        <button onClick={onOpen}>查看详情</button>
        <button {...listeners} {...attributes} title="拖拽到右侧时间轴以嵌入">
          拖拽嵌入
        </button>
      </div>
    </div>
  );
}
