import { detectFacesHere, ModelLoadError } from './faces.js';

let queue = Promise.resolve(); // one photo at a time

self.onmessage = ({ data: { id, data, width, height } }) => {
  // Tells the page the worker is alive and moving (it gives up on one that stays silent), at most a few times a second.
  let last = 0;
  const progress = () => {
    const now = Date.now();
    if (now - last < 250) return;
    last = now;
    self.postMessage({ id, progress: true });
  };
  queue = queue
    .then(() => {
      progress();
      return detectFacesHere(new ImageData(data, width, height), progress);
    })
    .then(
      (faces) => self.postMessage({ id, faces }),
      (error) => self.postMessage({ id, error: String(error?.message ?? error), load: error instanceof ModelLoadError }),
    );
};
