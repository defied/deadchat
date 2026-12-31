import { useState, type ReactNode } from 'react';
import { Bot, Brain, ChevronRight, FileText, User, Wrench } from 'lucide-react';
import type { ChatMessage, ToolStep } from '../../api/chat';
import { isImageAttachment } from '../../api/chat';
import type { StreamState } from '../../hooks/useChatSession';
import { ToolCallBlock } from '../ToolCallBlock';
import { CopyButton, Markdown } from './Markdown';

export function ThinkingBlock({ text, live }: { text: string; live?: boolean }) {
  const [open, setOpen] = useState(false);
  if (!text.trim()) return null;
  const words = text.trim().split(/\s+/).length;
  return (
    <details className="thinking" open={open} onToggle={(e) => setOpen((e.target as HTMLDetailsElement).open)}>
      <summary>
        <Brain size={13} />
        {live ? 'Thinking…' : 'Reasoning'}
        <span style={{ opacity: 0.7 }}>· {words} words</span>
        <ChevronRight size={13} style={{ transform: open ? 'rotate(90deg)' : undefined, transition: 'transform 0.15s' }} />
      </summary>
      <div className="thinking-content">{text}</div>
    </details>
  );
}

function Attachments({ message }: { message: ChatMessage }) {
  if (!message.attachments?.length) return null;
  return (
    <div className="msg-attachments">
      {message.attachments.map((a) =>
        isImageAttachment(a) ? (
          <a key={a.id} href={a.url} target="_blank" rel="noopener noreferrer" title={a.filename}>
            <img className="attachment-thumb" src={a.url} alt={a.filename} />
          </a>
        ) : (
          <a key={a.id} className="attachment-chip" href={a.url} target="_blank" rel="noopener noreferrer">
            <FileText size={13} />
            <span>{a.filename}</span>
          </a>
        ),
      )}
    </div>
  );
}

/** What an agent looked up for a stored reply. */
function StepsBlock({ steps }: { steps: ToolStep[] }) {
  return (
    <details className="thinking">
      <summary>
        <Wrench size={13} />
        {steps.length} lookup{steps.length === 1 ? '' : 's'}
      </summary>
      <ul className="thinking-content msg-steps">
        {steps.map((s, i) => (
          <li key={i}>
            <code>{s.name}</code> {JSON.stringify(s.input)} → {s.summary}
          </li>
        ))}
      </ul>
    </details>
  );
}

export function MessageView({ message, extra }: { message: ChatMessage; extra?: ReactNode }) {
  const isUser = message.role === 'user';
  const isError = message.local === 'error';
  return (
    <div className={`msg ${isUser ? 'msg-user' : 'msg-assistant'}${isError ? ' msg-error' : ''}`}>
      <div className="msg-avatar">{isUser ? <User size={15} /> : <Bot size={15} />}</div>
      <div className="msg-body">
        {!isUser && message.thinking && <ThinkingBlock text={message.thinking} />}
        {!isUser && !!message.tools?.length && <StepsBlock steps={message.tools} />}
        <Attachments message={message} />
        {(message.content || isUser) && (
          <div className="msg-bubble">
            {isUser ? <div style={{ whiteSpace: 'pre-wrap' }}>{message.content}</div> : <Markdown text={message.content} />}
          </div>
        )}
        {!isUser && !message.content && !isError && (
          <div className="msg-bubble" style={{ color: 'var(--color-text-dim)', fontStyle: 'italic' }}>
            (stopped before answering)
          </div>
        )}
        {extra}
        {!isError && message.content && (
          <div className="msg-tools">
            <CopyButton text={message.content} label="Copy message" />
          </div>
        )}
      </div>
    </div>
  );
}

/** `pausedOn`: the machine this reply is waiting for, while it's paused. */
export function StreamingMessage({ stream, pausedOn }: { stream: StreamState; pausedOn?: string }) {
  const waiting = !stream.text && !stream.thinking && stream.toolCalls.length === 0;
  return (
    <div className="msg msg-assistant">
      <div className="msg-avatar">
        <Bot size={15} />
      </div>
      <div className="msg-body">
        {stream.thinking && <ThinkingBlock text={stream.thinking} live={!stream.text} />}
        {stream.toolCalls.length > 0 && (
          <div>
            {stream.toolCalls.map((tc) => (
              <ToolCallBlock key={tc.id} tc={tc} />
            ))}
          </div>
        )}
        {pausedOn && <div className="composer-hint">{pausedOn} is paused. The reply comes when it's resumed.</div>}
        {waiting && !pausedOn && (
          <div className="typing" aria-label="Waiting for the model">
            <span />
            <span />
            <span />
          </div>
        )}
        {stream.text && (
          <div className="msg-bubble">
            <Markdown text={stream.text} />
            <span className="cursor" />
          </div>
        )}
      </div>
    </div>
  );
}
