import { useEffect, useState } from 'react';
import { ExternalLink, Image as ImageIcon, Play } from 'lucide-react';
import { useApi } from '../api';
import { Avatar, Drawer, Pill, PlatformBadge, type Post } from '../components';
import { FORMAT_LABEL, KIND_LABEL, KIND_TONE, embedFor, imgSrc, fmtDate, fmtNum, placeholderBg } from '../lib';

type Detail = Post & {
  comments: Array<{ id: number; text: string; likes: number | null; kind: string | null; sentiment: string | null }>;
  history: Array<{ observed_at: string; likes: number | null; comments: number | null; shares: number | null; views: number | null }>;
};

/**
 * Ảnh đã tải về máy, hoặc bản nhúng chính thức của bài (xem được video). Bài video hoặc không có ảnh thì mở sẵn bản nhúng.
 * Bản nhúng chỉ tải khi hiện ra, nên không làm chậm trang.
 */
function PostMedia({ p }: { p: Detail }) {
  const img = imgSrc(p.screenshot, p.media_url);
  const embed = embedFor(p);
  const isVideo = p.type === 'reel' || p.type === 'video';
  const [mode, setMode] = useState<'img' | 'embed'>(!img || isVideo ? 'embed' : 'img');
  useEffect(() => setMode(!img || isVideo ? 'embed' : 'img'), [p.id, img, isVideo]);
  const show = embed && mode === 'embed' ? 'embed' : 'img';
  return (
    <div className="col gap8">
      {embed && img && (
        <div className="row gap4">
          <button type="button" className={'btn sm' + (show === 'img' ? ' primary' : '')} onClick={() => setMode('img')}><ImageIcon size={13} />Ảnh</button>
          <button type="button" className={'btn sm' + (show === 'embed' ? ' primary' : '')} onClick={() => setMode('embed')}><Play size={13} />Bài gốc{isVideo ? ' (video)' : ''}</button>
        </div>
      )}
      {show === 'embed' && embed ? (
        <div style={{ display: 'flex', justifyContent: 'center', background: 'var(--bg-soft, #f4f4f5)', borderRadius: 12, padding: 8 }}>
          <iframe
            key={embed.src}
            src={embed.src}
            title="Bài gốc"
            width={400}
            height={embed.height}
            style={{ border: 'none', maxWidth: '100%', background: '#fff', borderRadius: 8 }}
            loading="lazy"
            allow="autoplay; clipboard-write; encrypted-media; picture-in-picture; web-share"
            allowFullScreen
          />
        </div>
      ) : (
        <div className="pv-media" style={{ aspectRatio: '16/10', ...(img ? { backgroundImage: `url(${img})` } : { background: placeholderBg(p.competitor_color, p.id) }) }}>
          {!img && <span className="pv-media-text">{p.hook}</span>}
        </div>
      )}
      {show === 'embed' && <div className="small muted">Bản nhúng do Facebook/Instagram/Threads/TikTok hiển thị trực tiếp. Bài đã bị xoá hoặc ẩn thì khung sẽ trống.</div>}
    </div>
  );
}

export function PostDrawer({ id, onClose }: { id: number | null; onClose: () => void }) {
  const { data: p } = useApi<Detail>(id ? `/posts/${id}` : null);
  const show = id != null && p && p.id === id;
  return (
    <Drawer
      open={id != null}
      onClose={onClose}
      title={show ? <div className="row gap8"><Avatar name={p.competitor_name} color={p.competitor_color} /><div><b>{p.competitor_name}</b><div className="small muted">{fmtDate(p.posted_at, true)}</div></div></div> : 'Đang tải…'}
    >
      {show && (
        <>
          <div className="row gap8 wrap">
            <PlatformBadge platform={p.platform} />
            {p.format && <Pill tone="info">{FORMAT_LABEL[p.format] ?? p.format}</Pill>}
            {p.type && <Pill>{p.type}</Pill>}
            {p.paid_partnership ? <Pill tone="brand">Paid partnership</Pill> : null}
            {p.source === 'muse' ? <Pill tone="warn">Số liệu Agent, nên kiểm</Pill> : <Pill tone="good">Nguồn: {p.source}</Pill>}
          </div>
          <PostMedia p={p} />
          <dl className="kv">
            <dt>Hook</dt><dd>{p.hook ?? <span className="muted">Chưa phân tích</span>}</dd>
            <dt>Chủ đề</dt><dd>{p.topic ?? '—'}</dd>
            <dt>Sản phẩm</dt><dd>{p.products.length ? p.products.join(', ') : '—'}</dd>
            <dt>Khuyến mãi</dt><dd>{p.promo?.has ? [p.promo.campaign, p.promo.discount, p.promo.code && `mã ${p.promo.code}`].filter(Boolean).join(' · ') : '—'}</dd>
            <dt>View</dt><dd className="num">{fmtNum(p.views)}</dd>
            <dt>Like · Comment · Share</dt><dd className="num">{fmtNum(p.likes)} · {fmtNum(p.comments_count)} · {fmtNum(p.shares)}</dd>
            <dt>Hashtag</dt><dd>{p.hashtags.join(' ') || '—'}</dd>
            <dt>Creator</dt><dd>{p.mentions.join(', ') || '—'}</dd>
          </dl>
          <div>
            <div className="eyebrow">Caption</div>
            <p style={{ whiteSpace: 'pre-wrap', margin: '6px 0 0' }}>{p.caption}</p>
          </div>
          {!p.url.startsWith('noid:') && (
            <a className="btn" href={p.url} target="_blank" rel="noreferrer" style={{ alignSelf: 'flex-start' }}><ExternalLink size={14} />Mở bài gốc</a>
          )}
          <div className="col gap8">
            <div className="eyebrow">Comment ({p.comments.length})</div>
            {p.comments.map((c) => (
              <div className="quote" key={c.id}>
                <span>{c.text}</span>
                {c.kind && <Pill tone={KIND_TONE[c.kind]}>{KIND_LABEL[c.kind] ?? c.kind}</Pill>}
              </div>
            ))}
          </div>
          {p.history.length > 1 && (
            <div className="col gap8">
              <div className="eyebrow">Số liệu qua các lần quét</div>
              <div className="table-wrap">
                <table>
                  <thead><tr><th>Lúc</th><th>View</th><th>Like</th><th>Comment</th></tr></thead>
                  <tbody>{p.history.map((h) => <tr key={h.observed_at}><td>{fmtDate(h.observed_at, true)}</td><td className="num">{fmtNum(h.views)}</td><td className="num">{fmtNum(h.likes)}</td><td className="num">{fmtNum(h.comments)}</td></tr>)}</tbody>
                </table>
              </div>
            </div>
          )}
        </>
      )}
    </Drawer>
  );
}
