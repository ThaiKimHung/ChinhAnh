import React, { useEffect, useState } from 'react';

/**
 * A component that is not part of the first load. `preload` fetches it before it is needed. Until it is here, `Message`
 * says so, and offers to try again after a failed download, which must not take the photo being edited down with it.
 */
export function lazyPart(load, name, Message = React.Fragment) {
  let Loaded, pending;
  const fetchPart = () => pending ??= load().then((module) => { Loaded = module.default; }, (error) => {
    pending = undefined; // the next try asks the network again
    throw error;
  });

  function Part(props) {
    const wanted = props.isOpen !== false;
    const [attempt, setAttempt] = useState(0);
    const [failed, setFailed] = useState(false);
    const [, setReady] = useState(!!Loaded);
    useEffect(() => {
      if (!wanted || Loaded) return undefined;
      let gone = false;
      fetchPart().then(() => !gone && setReady(true), () => !gone && setFailed(true));
      return () => {
        gone = true;
        setFailed(false);
      };
    }, [attempt, wanted]);

    if (Loaded) return <Loaded {...props} />;
    if (!wanted) return null;
    return (
      <Message {...(Message === React.Fragment ? {} : { onClose: props.onClose })}>
        {failed ? (
          <>
            <p role="alert">Không tải được phần {name}. Hãy kiểm tra kết nối mạng.</p>
            <button type="button" onClick={() => setAttempt(attempt + 1)} className="min-h-11 rounded-lg bg-[#343537] px-4">Thử lại</button>
          </>
        ) : <p role="status">Đang mở…</p>}
      </Message>
    );
  }
  Part.preload = () => fetchPart().catch(() => {});
  return Part;
}
