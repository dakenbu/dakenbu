export const PURPOSE_LIMIT = 200;

export const organizerStatuses = ["none", "pending", "approved", "rejected", "withdrawn", "revoked"] as const;
export type OrganizerStatus = typeof organizerStatuses[number];

export type OrganizerAccess = {
  userId: string;
  status: OrganizerStatus;
  applicationId: string | null;
  requestedAt: number | null;
  decidedAt: number | null;
};

// An old tab cannot submit on behalf of a different login or overwrite a
// newer decision. The worker always gets the actual account from its cookie.
export type OrganizerRequest =
  | { op: "apply"; expectedUserId: string; previous: string | null; purpose: string }
  | { op: "withdraw"; expectedUserId: string; applicationId: string };
