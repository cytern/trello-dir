import { DndContext, closestCenter } from '@dnd-kit/core';
import type { DragEndEvent } from '@dnd-kit/core';
import { SortableContext, verticalListSortingStrategy, arrayMove, useSortable } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import dayjs from 'dayjs';
import { useEffect, useMemo, useState } from 'react';
import { api } from '../lib/api';
import type { Email } from '../lib/api';
import type { ApiConfig } from '../lib/config';
import DetailModal from './DetailModal';

type Props = {
  cfg: ApiConfig;
  selectedEmailId: string | null;
  onSelect: (id: string) => void;
  onDragPayload?: (payload: DragPayload) => void;
};

export default function EmailList({ cfg, selectedEmailId, onSelect }: Props) {
  const [q, setQ] = useState('');
  const [items, setItems] = useState<Email[]>([]);
  const [nextToken, setNextToken] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const ids = useMemo(() => items.map((x) => x.emailId), [items]);

  const [openId, setOpenId] = useState<string | null>(null);
  const [detail, setDetail] = useState<Email | null>(null);
  const [notes, setNotes] = useState('');

  async function load(reset: boolean) {
    setLoading(true);
    setError(null);
    try {
      const res = await api.listEmails(cfg, { limit: 20, nextToken: reset ? null : nextToken, q: q.trim() || undefined });
      setItems((prev) => (reset ? res.items : [...prev, ...res.items]));
      setNextToken(res.nextToken);
    } catch (e: any) {
      setError(String(e?.message ?? e));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    // 初次加载
    load(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cfg.baseUrl, cfg.apiKey]);

  async function open(emailId: string) {
    setOpenId(emailId);
    const full = await api.getEmail(cfg, emailId);
    setDetail(full);
    setNotes(String(full.notes ?? ''));
  }

  async function saveNotes() {
    if (!detail) return;
    await api.updateEmail(cfg, detail.emailId, { notes });
    setDetail({ ...detail, notes });
  }

  return (
    <div className="emailList">
      <div className="row">
        <input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="搜索（subject/body/from）"
          onKeyDown={(e) => {
            if (e.key === 'Enter') load(true);
          }}
        />
        <button onClick={() => load(true)} disabled={loading}>
          搜索
        </button>
      </div>

      {error && <div className="error">加载失败：{error}</div>}

      <DndContext
        collisionDetection={closestCenter}
        onDragEnd={(e: DragEndEvent) => {
          const { active, over } = e;
          if (!over || active.id === over.id) return;
          const oldIndex = ids.indexOf(String(active.id));
          const newIndex = ids.indexOf(String(over.id));
          setItems((items) => arrayMove(items, oldIndex, newIndex));
        }}
      >
        <SortableContext items={ids} strategy={verticalListSortingStrategy}>
          <div className="list">
            {items.map((m) => (
              <EmailRow
                key={m.emailId}
                email={m}
                selected={m.emailId === selectedEmailId}
                onClick={() => onSelect(m.emailId)}
                onOpen={() => open(m.emailId)}
              />
            ))}
          </div>
        </SortableContext>
      </DndContext>

      <div className="row">
        <button onClick={() => load(false)} disabled={loading || !nextToken}>
          {nextToken ? (loading ? '加载中...' : '加载更多') : '没有更多'}
        </button>
      </div>

      <DetailModal
        title={detail?.title || detail?.subject || '邮件详情'}
        open={!!openId}
        onClose={() => {
          setOpenId(null);
          setDetail(null);
        }}
      >
        {detail ? (
          <>
            <div style={{ marginBottom: 10, color: '#94a3b8' }}>
              <div>标题：{detail.title || detail.subject || '(无主题)'}</div>
              <div>摘要：{detail.summary ?? (detail.content ?? detail.body ?? '').slice(0, 15)}</div>
              <div>时间：{dayjs(detail.createdAt).format('YYYY-MM-DD HH:mm:ss')}</div>
              <div>From：{detail.from}</div>
              <div>To：{detail.to}</div>
            </div>
            <div style={{ whiteSpace: 'pre-wrap', marginBottom: 12 }}>
              {detail.content ?? detail.body ?? ''}
            </div>
            <div style={{ marginBottom: 6, fontWeight: 700 }}>详情备注（可写任何文字）</div>
            <textarea className="textarea" value={notes} onChange={(e) => setNotes(e.target.value)} />
            <div style={{ marginTop: 10 }}>
              <button onClick={saveNotes}>保存备注</button>
            </div>
          </>
        ) : (
          <div>加载中...</div>
        )}
      </DetailModal>
    </div>
  );
}

export type DragPayload = {
  sourceType: 'email';
  sourceId: string;
  title: string;
  summary: string;
  content: string;
};

function EmailRow({
  email,
  selected,
  onClick,
  onOpen,
}: {
  email: Email;
  selected: boolean;
  onClick: () => void;
  onOpen: () => void;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: email.emailId });
  const style: React.CSSProperties = {
    transform: CSS.Transform.toString(transform),
    transition,
    opacity: isDragging ? 0.7 : 1,
  };

  return (
    <div
      ref={setNodeRef}
      style={style}
      className={`emailRow ${selected ? 'selected' : ''}`}
      onClick={onClick}
      {...attributes}
      {...listeners}
    >
      <div className="emailSubject">{email.title || email.subject || '(无主题)'}</div>
      <div className="emailMeta">
        <span>{(email.summary ?? (email.content ?? email.body ?? '').slice(0, 15)) || '-'}</span>
        <span>{email.createdAt ? dayjs(email.createdAt).format('MM-DD HH:mm') : ''}</span>
      </div>
      <div style={{ marginTop: 8 }}>
        <button
          onClick={(e) => {
            e.stopPropagation();
            onOpen();
          }}
        >
          查看全文
        </button>
      </div>
    </div>
  );
}
