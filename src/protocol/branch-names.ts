const SHARED = /^(main|master|develop|development|dev|trunk|staging|production|releases?\/.+|release-.+)$/i;
/** Whether people share a branch with this name. */
export const isSharedName = (name: string) => SHARED.test(name);
