export function hasVerifiedWorkspaceIdentity(user) {
  return Boolean(user?.emailVerifiedAt);
}
