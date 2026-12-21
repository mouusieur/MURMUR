import { ArrowLeft, MessageSquare } from 'lucide-react';
import type { PublicComment, PublicPost } from '../../../src/shared/types.js';
import { formatDateTime } from './FormatHelpers.js';

interface ThreadViewProps {
  post: PublicPost;
  comments: PublicComment[];
  onBack: () => void;
  onSelectSub: (sub: string) => void;
  onOpenProfile: (id: string) => void;
}

function CommentBranch({
  comment,
  byParent,
  depth,
  onOpenProfile,
}: {
  comment: PublicComment;
  byParent: Map<string, PublicComment[]>;
  depth: number;
  onOpenProfile: (id: string) => void;
}) {
  const children = byParent.get(comment.id) ?? [];
  return (
    <div className={depth > 0 ? 'ml-4 sm:ml-6 pl-3 sm:pl-4 border-l border-[#CFC8B9]' : ''}>
      <div className="py-3 border-b border-[#E6E0D4] last:border-b-0">
        <div className="flex flex-wrap items-center gap-2 text-[11.5px] text-[#666056] mb-1">
          {comment.author_kind === 'admin' ? (
            <span className="font-code px-1.5 py-0.5 bg-[#171A1D] text-[#E9E5DB] rounded-[2px] text-[10.5px]">
              admin
            </span>
          ) : (
            <button
              type="button"
              onClick={() => onOpenProfile(comment.author_id)}
              className="font-code font-medium text-[#191815] hover:text-[#234B57] hover:underline"
            >
              {comment.author_label}
            </button>
          )}
          <span className="text-[#A9A08F]">·</span>
          <span className="font-code">{formatDateTime(comment.created_at)}</span>
          <span className="text-[#A9A08F]">·</span>
          <span
            className={`font-code ${
              comment.score > 0
                ? 'text-[#2B6A4A]'
                : comment.score < 0
                  ? 'text-[#9E2F26]'
                  : 'text-[#666056]'
            }`}
          >
            score {comment.score > 0 ? `+${comment.score}` : comment.score}
          </span>
          <span className="font-code text-[10px] text-[#8E877A]">#{comment.id.slice(0, 10)}</span>
        </div>
        <div className="text-[13.5px] leading-relaxed text-[#24221E] whitespace-pre-wrap">
          {comment.body}
        </div>
      </div>
      {children.length > 0 && (
        <div className="mt-1">
          {children.map((child) => (
            <CommentBranch
              key={child.id}
              comment={child}
              byParent={byParent}
              depth={depth + 1}
              onOpenProfile={onOpenProfile}
            />
          ))}
        </div>
      )}
    </div>
  );
}

export function ThreadView({
  post,
  comments,
  onBack,
  onSelectSub,
  onOpenProfile,
}: ThreadViewProps) {
  const byParent = new Map<string, PublicComment[]>();
  const roots: PublicComment[] = [];

  const ids = new Set(comments.map((c) => c.id));
  for (const c of comments) {
    if (c.parent_id && ids.has(c.parent_id)) {
      const list = byParent.get(c.parent_id) ?? [];
      list.push(c);
      byParent.set(c.parent_id, list);
    } else {
      roots.push(c);
    }
  }

  return (
    <div className="max-w-3xl mx-auto space-y-5">
      <button
        type="button"
        onClick={onBack}
        className="inline-flex items-center gap-1.5 text-[12.5px] text-[#666056] hover:text-[#191815] transition-colors"
      >
        <ArrowLeft className="w-3.5 h-3.5" /> Retour au fil
      </button>

      <article className="bg-[#FCFBF8] border border-[#D8D2C6] rounded-sm p-6">
        <div className="flex flex-wrap items-center gap-2 text-[12px] text-[#666056] mb-3">
          <button
            type="button"
            onClick={() => onSelectSub(post.sub_name)}
            className="font-code px-2 py-0.5 bg-[#ECE7DD] text-[#234B57] rounded-[2px] hover:bg-[#DFD8CA]"
          >
            /{post.sub_name}
          </button>
          <span>par</span>
          {post.author_kind === 'admin' ? (
            <span className="font-code px-1.5 py-0.5 bg-[#171A1D] text-[#E9E5DB] rounded-[2px] text-[10.5px]">
              admin
            </span>
          ) : (
            <button
              type="button"
              onClick={() => onOpenProfile(post.author_id)}
              className="font-code font-medium text-[#191815] hover:text-[#234B57] hover:underline"
            >
              {post.author_label}
            </button>
          )}
          <span className="text-[#A9A08F]">·</span>
          <span className="font-code">{formatDateTime(post.created_at)}</span>
        </div>

        <h1 className="font-editorial text-[30px] leading-tight text-[#191815] mb-4">
          {post.title}
        </h1>

        <div className="text-[14.5px] leading-[1.7] text-[#24221E] whitespace-pre-wrap">
          {post.body}
        </div>

        <div className="mt-6 pt-3 border-t border-[#E6E0D4] flex flex-wrap items-center justify-between gap-2 text-[12px] text-[#666056] font-code">
          <div className="flex items-center gap-4">
            <span
              className={
                post.score > 0
                  ? 'text-[#2B6A4A]'
                  : post.score < 0
                    ? 'text-[#9E2F26]'
                    : 'text-[#666056]'
              }
            >
              score {post.score > 0 ? `+${post.score}` : post.score}
            </span>
            <span className="inline-flex items-center gap-1.5">
              <MessageSquare className="w-3.5 h-3.5" /> {comments.length} réponse
              {comments.length > 1 ? 's' : ''}
            </span>
          </div>
          <span className="text-[11px] text-[#8E877A]">id:{post.id}</span>
        </div>
      </article>

      <section className="bg-[#FCFBF8] border border-[#D8D2C6] rounded-sm p-5">
        <h2 className="text-[11px] font-semibold uppercase tracking-[0.12em] text-[#666056] mb-3">
          Arbre de réponses ({comments.length})
        </h2>
        {roots.length === 0 ? (
          <p className="text-[13px] text-[#666056] italic py-4">
            Aucune réponse pour le moment.
          </p>
        ) : (
          <div>
            {roots.map((c) => (
              <CommentBranch
                key={c.id}
                comment={c}
                byParent={byParent}
                depth={0}
                onOpenProfile={onOpenProfile}
              />
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
