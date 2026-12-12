import { useState } from 'react';
import { Avatar } from './SupportShell.jsx';
import { UI_LOCALE } from '../formatTime.js';

/** "14:02", on the viewer's own clock and zone. */
export const timeText = (ms) =>
  new Date(ms).toLocaleTimeString(UI_LOCALE, { hour: '2-digit', minute: '2-digit' });

/** "Today", "Yesterday" or "Sat 7 Nov": the divider above the first message of a day. */
export function dayText(ms, now = Date.now()) {
  const d = new Date(ms);
  const midnight = (t) => {
    const x = new Date(t);
    x.setHours(0, 0, 0, 0);
    return x.getTime();
  };
  const days = Math.round((midnight(now) - midnight(ms)) / 86_400_000);
  if (days === 0) return 'Today';
  if (days === 1) return 'Yesterday';
  return d.toLocaleDateString(UI_LOCALE, { weekday: 'short', day: 'numeric', month: 'short' });
}

/** The picture of a message: a link to the full size, and a sentence in its place when the file is gone. */
function Picture({ file, who }) {
  const [gone, setGone] = useState(false);
  if (gone) return <p className="sup-muted sup-gone">Image no longer available</p>;
  return (
    <a className="sup-picture" href={file.url} target="_blank" rel="noopener noreferrer">
      <img
        src={file.url}
        alt={`Image sent by ${who}`}
        width={file.width || undefined}
        height={file.height || undefined}
        loading="lazy"
        onError={() => setGone(true)}
      />
    </a>
  );
}

/**
 * One message of the conversation. The text is shown as text, never as HTML (React escapes it) and keeps its line
 * breaks; a long word with no spaces is broken, not cut (support.css: overflow-wrap). `kind`: 'me' (the member),
 * 'staff' (a name and a picture, or "Staff") and 'system' (a line in the middle: "Nova joined the conversation").
 * `showName` is false for a staff message that follows another from the same person.
 */
export default function ChatBubble({ message, showName = true, delivered = false }) {
  if (message.kind === 'system') {
    return (
      <div className="sup-system">
        <span>{message.text}</span>
      </div>
    );
  }
  const mine = message.kind === 'me';
  const who = mine ? 'you' : message.name;
  return (
    <div className={`sup-row ${mine ? 'sup-row-me' : 'sup-row-staff'}`}>
      {mine ? null : (
        <div className="sup-row-avatar">
          {showName ? <Avatar src={message.avatar} name={message.name} size={32} /> : null}
        </div>
      )}
      <div className="sup-bubble-col">
        {!mine && showName ? (
          <span className="sup-muted sup-name">
            {message.name}
            <span className="sup-sr"> says</span>
          </span>
        ) : null}
        {mine ? <span className="sup-sr">You say</span> : null}
        {message.text ? <p className={`sup-bubble ${mine ? 'sup-bubble-me' : ''}`}>{message.text}</p> : null}
        {message.files?.map((f) => (
          <Picture key={f.id} file={f} who={who} />
        ))}
        <span className="sup-meta">
          <time dateTime={new Date(message.createdAt).toISOString()}>{timeText(message.createdAt)}</time>
          {delivered ? <span> · Delivered</span> : null}
        </span>
      </div>
    </div>
  );
}
