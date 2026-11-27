export interface RatingOptions {
  available: boolean;
  endsAt: string;
  members: { userId: string; nickname: string; rated: number }[];
}
