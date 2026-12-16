import { detectFacesHere } from './faces.js';

let queue = Promise.resolve(); // one photo at a time

self.onmessage = ({ data: { id, data, width, height } }) => {
  queue = queue
    .then(() => detectFacesHere(new ImageData(data, width, height)))
    .then((faces) => self.postMessage({ id, faces }), (error) => self.postMessage({ id, error: String(error?.message ?? error) }));
};
