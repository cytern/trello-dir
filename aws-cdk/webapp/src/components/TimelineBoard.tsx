import dayjs from 'dayjs';
import { useEffect, useMemo, useState } from 'react';
import { api } from '../lib/api';
import type { TimelineItem } from '../lib/api';
import type { ApiConfig } from '../lib/config';
import DetailModal from './DetailModal';
import { useDroppable } from '@dnd-kit/core';

export default function TimelineBoard({ cfg, refreshToken }: { cfg: ApiConfig; refreshToken: number }) {
  const [items, setItems] = useState<TimelineItem[]>([]);
  const [nextToken, setNextToken] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [searchStart, setSearchStart] = useState<string>(''); // ISO

  const [title, setTitle] = useState('');
  const [startAt, setStartAt] = useState('');
  const [endAt, setEndAt] = useState('');

  const drop = useDroppable({ id: 'timeline-drop' });

  const [open, setOpen] = useState(false);
  const [detail, setDetail] = useState<TimelineItem | null>(null);
  const [notes, setNotes] = useState('');

  const sorted = useMemo(() => {
    const noEnd = items.filter((x) => !x.endAt);
    const withEnd = items.filter((x) => !!x.endAt);
    return [...noEnd, ...withEnd];
  }, [items]);

  const columns = useMemo(() => {
    // 横轴：按天（默认 7 天），可在后续迭代做“加号扩展一天多个”
    const base = dayjs().startOf('day');
    return Array.from({ length: 7 }).map((_, i) => base.add(i, 'day'));
  }, []);

  async function load(reset: boolean) {
    setLoading(true);
    setError(null);
    try {
      const res = await api.listTimeline(cfg, {
        limit: 20,
        nextToken: reset ? null : nextToken,
        start: searchStart || undefined,
      });
      setItems((prev) => (reset ? res.items : [...prev, ...res.items]));
      setNextToken(res.nextToken);
    } catch (e: any) {
      setError(String(e?.message ?? e));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    load(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cfg.baseUrl, cfg.apiKey, refreshToken]);

  async function create() {
    if (!title || !startAt) return;
    await api.createTimeline(cfg, { title, startAt: new Date(startAt).toISOString(), endAt: endAt ? new Date(endAt).toISOString() : null });
    setTitle('');
    setStartAt('');
    setEndAt('');
    await load(true);
  }

  async function remove(itemId: string) {
    if (!confirm('确认删除？')) return;
    await api.deleteTimeline(cfg, itemId);
    await load(true);
  }

  async function openDetail(it: TimelineItem) {
    setDetail(it);
    setNotes(String(it.notes ?? ''));
    setOpen(true);
  }

  async function saveNotes() {
    if (!detail) return;
    await api.updateTimeline(cfg, detail.itemId, { notes });
    await load(true);
    setDetail({ ...detail, notes });
  }

  return (
    <div className="timeline">
      <div
        ref={drop.setNodeRef}
        style={{
          padding: 10,
          borderRadius: 10,
          border: '1px dashed rgba(148,163,184,0.45)',
          background: drop.isOver ? 'rgba(34,211,238,0.10)' : 'transparent',
          color: '#94a3b8',
          marginBottom: 10,
        }}
      >
        把左侧的“拖拽嵌入”按钮拖到这里，即可把邮件/任务嵌入到时间轴（右侧仅展示标题）。
      </div>

      <div className="row">
        <input
          value={searchStart}
          onChange={(e) => setSearchStart(e.target.value)}
          placeholder="起点搜索（ISO，如 2026-05-07T00:00:00Z）"
          style={{ flex: 1 }}
        />
        <button onClick={() => load(true)} disabled={loading}>
          搜索
        </button>
      </div>

      <div className="row form">
        <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="事项标题" style={{ flex: 2 }} />
        <input value={startAt} onChange={(e) => setStartAt(e.target.value)} placeholder="startAt（如 2026-05-07 10:00）" style={{ flex: 1 }} />
        <input value={endAt} onChange={(e) => setEndAt(e.target.value)} placeholder="endAt 可选" style={{ flex: 1 }} />
        <button onClick={create}>新增</button>
      </div>

      {error && <div className="error">加载失败：{error}</div>}

      <div className="grid">
        <div className="gridHeader">
          <div className="cell head leftHead">事项</div>
          {columns.map((d) => (
            <div key={d.toISOString()} className="cell head">
              {d.format('MM-DD')}
            </div>
          ))}
        </div>

        {sorted.map((it) => (
          <div key={it.itemId} className="gridRow">
            <div className="cell leftCell">
              <div className="itemTitle" style={{ cursor: 'pointer' }} onClick={() => openDetail(it)}>
                {it.title}
              </div>
              <div className="itemMeta">
                {dayjs(it.startAt).format('MM-DD HH:mm')}
                {it.endAt ? ` → ${dayjs(it.endAt).format('MM-DD HH:mm')}` : ''}
              </div>
              <div className="itemActions">
                <button onClick={() => remove(it.itemId)}>删除</button>
              </div>
            </div>
            {columns.map((d) => {
              const dayStart = d.startOf('day');
              const dayEnd = d.endOf('day');
              const s = dayjs(it.startAt);
              const e = it.endAt ? dayjs(it.endAt) : null;
              const active = s.isBefore(dayEnd) && (!e || e.isAfter(dayStart));
              return (
                <div key={d.toISOString()} className={`cell ${active ? 'active' : ''}`}>
                  {active ? '■' : ''}
                </div>
              );
            })}
          </div>
        ))}
      </div>

      <div className="row">
        <button onClick={() => load(false)} disabled={loading || !nextToken}>
          {nextToken ? (loading ? '加载中...' : '加载更多') : '没有更多'}
        </button>
      </div>

      <DetailModal title={detail?.title ?? '事项详情'} open={open} onClose={() => setOpen(false)}>
        {detail ? (
          <>
            <div style={{ marginBottom: 10, color: '#94a3b8' }}>
              <div>标题：{detail.title}</div>
              <div>来源：{detail.sourceType ? `${detail.sourceType}:${detail.sourceId}` : '手动创建'}</div>
            </div>
            {detail.content ? (
              <>
                <div style={{ marginBottom: 6, fontWeight: 700 }}>内容</div>
                <div style={{ whiteSpace: 'pre-wrap', marginBottom: 12 }}>{detail.content}</div>
              </>
            ) : null}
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
