// JSON shapes exchanged between the HTTP API and the client.
import type { CategoryId, DistrictId, Gender, LoginProvider, RegionId, SkillLevel } from './domain.ts';

export interface Interest {
  category: CategoryId;
  skill: SkillLevel;
}

export interface UserProfile {
  id: string;
  nickname: string;
  birthYear: number;
  gender: Gender;
  region: RegionId;
  district: DistrictId;
  featured: boolean;
  intro: string;
  interests: Interest[];
}

/** Editable fields of the profile screen (FR-01). */
export interface ProfileInput {
  nickname: string;
  birthYear: number;
  gender: Gender;
  region: RegionId;
  district: DistrictId;
}

export interface HealthResponse {
  ok: true;
  demoMode: boolean;
  /** Current demo time, ISO 8601 UTC. */
  now: string;
}

export interface SessionResponse {
  user: UserProfile;
  provider: LoginProvider | null;
}

export interface ClockState {
  now: string;
  offsetMs: number;
}

export interface ApiErrorBody {
  error: {
    code: string;
    message: string;
    /** Field name → Korean validation message. */
    fields?: Record<string, string>;
  };
}
