import { useEffect, useRef, useState } from "react";
import Dialog from "./Dialog.jsx";
import { maxAttachmentBytes, maxAttachmentMegabytes } from "../constants.js";

const PRESETS = {
  pen: { size: 4, opacity: 100 },
  marker: { size: 16, opacity: 80 },
  highlighter: { size: 32, opacity: 30 },
  eraser: { size: 24, opacity: 100 }
};

export default function ImageEditor({ attachment, onSave, onClose }) {
  const canvasRef = useRef(null);
  const imageRef = useRef(null);
  const drawingRef = useRef(false);
  const [tool, setTool] = useState("pen");
  const [color, setColor] = useState("#ff0000");
  const [size, setSize] = useState(4);
  const [opacity, setOpacity] = useState(100);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    const image = new window.Image();
    image.onload = () => {
      imageRef.current = image;
      const canvas = canvasRef.current;
      if (!canvas) return;
      canvas.width = image.naturalWidth;
      canvas.height = image.naturalHeight;
      setReady(true);
    };
    image.onerror = () => setError("This image could not be opened for editing.");
    image.src = attachment.previewUrl;
    return () => { image.onload = null; image.onerror = null; };
  }, [attachment.previewUrl]);

  function selectTool(nextTool) {
    setTool(nextTool);
    setSize(PRESETS[nextTool].size);
    setOpacity(PRESETS[nextTool].opacity);
  }

  function point(event) {
    const canvas = canvasRef.current;
    const rect = canvas.getBoundingClientRect();
    return { x: (event.clientX - rect.left) * canvas.width / rect.width, y: (event.clientY - rect.top) * canvas.height / rect.height };
  }

  function startStroke(event) {
    if (!ready || event.button !== 0) return;
    event.preventDefault();
    const canvas = canvasRef.current;
    canvas.setPointerCapture(event.pointerId);
    drawingRef.current = true;
    const ctx = canvas.getContext("2d");
    ctx.globalCompositeOperation = tool === "eraser" ? "destination-out" : "source-over";
    ctx.globalAlpha = opacity / 100;
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.lineWidth = size;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    const { x, y } = point(event);
    ctx.beginPath();
    ctx.arc(x, y, size / 2, 0, Math.PI * 2);
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(x, y);
  }

  function moveStroke(event) {
    if (!drawingRef.current) return;
    const ctx = canvasRef.current.getContext("2d");
    const { x, y } = point(event);
    ctx.lineTo(x, y);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(x, y);
  }

  function save() {
    if (!ready || saving) return;
    setSaving(true);
    const output = document.createElement("canvas");
    output.width = canvasRef.current.width;
    output.height = canvasRef.current.height;
    const ctx = output.getContext("2d");
    ctx.drawImage(imageRef.current, 0, 0);
    ctx.drawImage(canvasRef.current, 0, 0);
    output.toBlob((blob) => {
      if (!blob) {
        setError("Could not save the edited image.");
        setSaving(false);
        return;
      }
      if (blob.size > maxAttachmentBytes) {
        setError(`The edited image exceeds the ${maxAttachmentMegabytes} MB attachment limit.`);
        setSaving(false);
        return;
      }
      const name = `${attachment.file.name.replace(/\.[^.]+$/, "") || "image"}.png`;
      onSave(new File([blob], name, { type: "image/png" }));
    }, "image/png");
  }

  return (
    <Dialog className="image-editor" onClose={onClose} ariaLabel="Edit image" closeOnBackdrop={false}>
      <div className="image-editor-header"><strong>Draw on image</strong><button type="button" onClick={onClose} aria-label="Close editor">×</button></div>
      <div className="image-editor-tools" aria-label="Drawing tools">
        {Object.keys(PRESETS).map((preset) => <button key={preset} type="button" aria-pressed={tool === preset} onClick={() => selectTool(preset)}>{preset}</button>)}
        <label>Color <input type="color" value={color} onChange={(event) => setColor(event.target.value)} disabled={tool === "eraser"} /></label>
        <label>Thickness {size}px <input type="range" min="1" max="100" value={size} onChange={(event) => setSize(Number(event.target.value))} /></label>
        <label>Opacity {opacity}% <input type="range" min="1" max="100" value={opacity} onChange={(event) => setOpacity(Number(event.target.value))} /></label>
      </div>
      <div className="image-editor-viewport">
        <div className="image-editor-image">
          <img src={attachment.previewUrl} alt="Image being edited" draggable="false" />
          <canvas ref={canvasRef} aria-label="Drawing canvas" onPointerDown={startStroke} onPointerMove={moveStroke} onPointerUp={() => { drawingRef.current = false; }} onPointerCancel={() => { drawingRef.current = false; }} onLostPointerCapture={() => { drawingRef.current = false; }} />
        </div>
      </div>
      {error && <p role="alert">{error}</p>}
      <div className="image-editor-actions"><button type="button" onClick={onClose}>Cancel</button><button type="button" disabled={!ready || saving} onClick={save}>{saving ? "Saving…" : "Apply drawing"}</button></div>
    </Dialog>
  );
}
