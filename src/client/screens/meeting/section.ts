// Props shared by the sections of the meeting screen of a current (policy version 2) meeting.
// Each section loads its own data from its own endpoint and renders nothing when it has nothing to show.
export interface MeetingSectionProps {
  meetingId: string;
  /** Changes whenever any section reported a change; reload when it does. */
  version: number;
  /** Call after an action that changed the meeting so the other sections reload. */
  onChanged: () => void;
}
