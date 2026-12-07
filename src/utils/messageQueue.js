export const MESSAGE_QUEUE_LIMIT = 7;
export const MESSAGE_QUEUE_WARNING = "Too many messages in queue. Please wait for them to send.";

export function createMessageQueue(onChange) {
  let count = 0;
  return {
    acquire() {
      if (count >= MESSAGE_QUEUE_LIMIT) return null;
      count += 1;
      onChange(count);
      let released = false;
      return () => {
        if (released) return;
        released = true;
        count -= 1;
        onChange(count);
      };
    }
  };
}
