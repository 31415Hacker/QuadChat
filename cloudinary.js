import { auth } from "./firebase.js";

export async function uploadToCloudinary(file, kind = "message", { workerVerified = false, resourceType = "auto" } = {}) {
  if (!["auto", "raw"].includes(resourceType)) throw new Error("Invalid upload type.");
  if ((kind === "encrypted") !== (resourceType === "raw")) throw new Error("Invalid encrypted upload type.");
  if (!auth.currentUser) {
    throw new Error("Not signed in");
  }

  const idToken = await auth.currentUser.getIdToken();
  const signatureRes = await fetch("/api/cloudinary-signature", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${idToken}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      kind,
      fileName: file.name,
      fileType: file.type,
      fileSize: file.size,
      ...(workerVerified ? { workerVerified: true } : {})
    })
  });
  if (!signatureRes.ok) {
    const err = await signatureRes.json().catch(() => ({}));
    throw Object.assign(new Error(err.error || `Failed to get upload signature (${signatureRes.status})`), { status: signatureRes.status });
  }
  const { signature, timestamp, apiKey, cloudName, uploadPreset, type, intentId, publicId, overwrite } =
    await signatureRes.json();
  if (type !== "authenticated") throw new Error("Upload security is not configured.");

  const formData = new FormData();
  formData.append("file", file);
  if (uploadPreset) formData.append("upload_preset", uploadPreset);
  formData.append("cloud_name", cloudName);
  formData.append("api_key", apiKey);
  formData.append("timestamp", String(timestamp));
  formData.append("type", type);
  formData.append("signature", signature);
  if (intentId) {
    formData.append("public_id", publicId);
    formData.append("overwrite", String(overwrite));
  }

  const response = await fetch(
    `https://api.cloudinary.com/v1_1/${cloudName}/${resourceType}/upload`,
    {
      method: "POST",
      body: formData
    }
  );

  if (!response.ok) {
    const errorBody = await response.text();
    throw Object.assign(new Error(`Upload failed (${response.status}): ${errorBody}`), { status: response.status });
  }

  const result = await response.json();
  if (result.type !== "authenticated") throw new Error("Upload was not stored as authenticated.");
  if (resourceType === "raw" && result.resource_type !== "raw") throw new Error("Upload was not stored as a raw file.");
  const deliveryRes = await fetch("/api/cloudinary-signature", {
    method: "POST",
    headers: { Authorization: `Bearer ${await auth.currentUser.getIdToken()}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      action: "delivery", publicId: result.public_id, version: result.version,
      resourceType: result.resource_type, format: result.format, uploadSignature: result.signature,
      ...(intentId ? { intentId } : {})
    })
  });
  const delivery = await deliveryRes.json().catch(() => ({}));
  if (!deliveryRes.ok) throw Object.assign(new Error(delivery.error || "Could not secure the uploaded file."), { status: deliveryRes.status });
  if (typeof delivery.url !== "string") throw new Error("Invalid upload verification response.");
  if (workerVerified) {
    if (typeof delivery.assetId !== "string") throw new Error("Upload verification did not return an asset ID.");
    return { url: delivery.url, assetId: delivery.assetId };
  }
  return delivery.url;
}
