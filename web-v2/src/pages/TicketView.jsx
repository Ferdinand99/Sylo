import { useParams } from 'react-router-dom';
import TicketConversation from './TicketConversation.jsx';

// The route of one ticket (`/guilds/:id/tickets/:ticketId`), a direct link or a tap on a row on a phone. The inbox
// (TicketsInbox.jsx) is the layout around it and keeps the list; this only hands the conversation its ticket, and a
// fresh start when the number in the address changes.
export default function TicketView() {
  const { ticketId } = useParams();
  return <TicketConversation key={ticketId} />;
}
