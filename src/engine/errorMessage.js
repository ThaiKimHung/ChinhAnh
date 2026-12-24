/**
 * An error to show. The app writes its own messages in Vietnamese. Others, from
 * the browser or a library, are replaced by `message` and kept as the cause.
 */
export function explainError(error, message) {
  if (/[À-ỹ]/.test(error?.message)) return error;
  const explained = new Error(message, { cause: error });
  console.error(explained);
  return explained;
}
