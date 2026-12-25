import { detectFaces } from './faceJob.js';
import { resolveFaceSession } from './faces.js';

/** The session with the faces its edits belong to, detected again where they are missing. */
export async function sessionWithFaceAnchors(session) {
  const indices = Object.keys(session?.beauty?.perFace ?? {});
  if (session?.faceRefresh) {
    return resolveFaceSession(session, detectFaces).catch((error) => {
      if (indices.length) throw error;
      return { ...session, faceRefresh: null }; // nobody has settings of their own to lose
    });
  }
  if (!indices.length || indices.every((index) => session.faces?.[index])) return session;
  const faces = await detectFaces(session.workData).catch(() => []);
  if (!indices.every((index) => faces[index])) {
    throw new Error('Chưa nhận diện lại đủ khuôn mặt để giữ các chỉnh sửa riêng.');
  }
  return { ...session, faces };
}
