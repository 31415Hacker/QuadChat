// ICE candidates may arrive before the remote SDP on a separate listener.
export function createIceCandidateQueue(pc, onError = () => {}) {
  const pending = [];
  let ready = false;
  let chain = Promise.resolve();
  function enqueue(candidate) {
    chain = chain.then(async () => {
      if (pc.signalingState !== "closed") await pc.addIceCandidate(candidate);
    }).catch(onError);
    return chain;
  }
  return {
    add(candidate) {
      if (!ready) { pending.push(candidate); return; }
      return enqueue(candidate);
    },
    remoteDescriptionSet() {
      if (ready) return chain;
      ready = true;
      pending.splice(0).forEach(enqueue);
      return chain;
    }
  };
}
