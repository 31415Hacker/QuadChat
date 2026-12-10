// Isolated bootstrap helper. Call only after fresh identity, active session,
// and durable rate-limit checks. The backing store must use an atomic
// create-if-absent precondition and must never delete or replace a reservation.
function denied() {
  return new Error("Salt reservation unavailable.");
}

function decodeSalt(value) {
  if (typeof value !== "string" || !/^[A-Za-z0-9+/]{22}==$/.test(value)) throw denied();
  const binary = atob(value);
  if (binary.length !== 16 || btoa(binary) !== value) throw denied();
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

function encodeSalt(bytes) {
  return btoa(String.fromCharCode(...bytes));
}

export async function getOrReserveGoogleSalt(uid, { readReservation, createIfAbsent, randomBytes = crypto.getRandomValues.bind(crypto) }) {
  try {
    if (typeof uid !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(uid)) throw denied();
    let reservation = await readReservation(uid);
    if (!reservation) {
      const candidate = encodeSalt(randomBytes(new Uint8Array(16)));
      // createIfAbsent returns true on creation or false on a precondition
      // conflict. Network/permission errors must throw; they cannot be treated
      // as conflicts or as permission to derive a key.
      const created = await createIfAbsent(uid, candidate);
      if (created !== true && created !== false) throw denied();
      reservation = created ? candidate : await readReservation(uid);
    }
    return decodeSalt(reservation);
  } catch {
    throw denied();
  }
}
