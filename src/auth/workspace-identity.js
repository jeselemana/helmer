import { MicrosoftIdentitySchema } from "./validation.js";

export function hasVerifiedWorkspaceIdentity(user) {
  return Boolean(user?.emailVerifiedAt ||
    (user?.email === null && MicrosoftIdentitySchema.safeParse(user.microsoftIdentity).success));
}
