/**
 * An error to show. The app writes its own messages in Vietnamese. Others, from
 * the browser or a library, are replaced by `message` and kept as the cause.
 */
export function explainError(error, message) {
  if (/[À-ỹ]/.test(error?.message)) return error;
  // Without the network, or in a page older than the last deploy: nothing is wrong with the file.
  if (/dynamically imported module/.test(error?.message)) message = 'Không tải được phần xử lý này. Hãy kiểm tra kết nối rồi thử lại, hoặc tải lại trang.';
  const explained = new Error(message, { cause: error });
  console.error(explained);
  return explained;
}
