import { Camera, CameraOff, MessageCircle, Mic, MicOff, Monitor, MonitorOff, Phone, PhoneOff, Users, Waves } from "lucide-react";
import { NOISE_MODE_LABELS } from "../utils/noiseSuppression.js";

function NoiseModeButton({ noiseMode, onCycleNoiseMode }) {
  const label = NOISE_MODE_LABELS[noiseMode] || noiseMode;
  return (
    <button
      className={`call-action-btn noise-mode-button${noiseMode !== "off" ? " call-action-btn--active" : ""}`}
      type="button"
      onClick={onCycleNoiseMode}
      title={`Noise suppression: ${label}`}
      aria-label={`Noise suppression: ${label}. Click to change.`}
    >
      <Waves size={16} />
      <span>{label}</span>
    </button>
  );
}

export function ScreenShareRequestBanner({ screenShareRequest, onStopSharing }) {
  if (!screenShareRequest) return null;

  return (
    <div className="screen-share-request">
      <span>{screenShareRequest.name} wants to share their screen. Stop sharing and let them share instead?</span>
      <div className="screen-share-request-actions">
        <button className="call-action-btn" type="button" onClick={onStopSharing}>
          Stop sharing
        </button>
      </div>
    </div>
  );
}

export function ActiveCallBar({
  callStatus,
  callPartnerName,
  remoteMuted,
  remoteScreenStream,
  isSharingScreen,
  viewingScreen,
  setViewingScreen,
  callMuted,
  toggleCallMute,
  toggleScreenShare,
  hangUp,
  remoteAudioRef,
  screenAudioRef,
  cameraEnabled,
  toggleCamera,
  noiseMode,
  onCycleNoiseMode
}) {
  return (
    <div className="active-call-bar">
      <audio ref={remoteAudioRef} autoPlay />
      <audio ref={screenAudioRef} autoPlay />
      <div className="active-call-info">
        <Phone size={15} />
        <span>{callStatus === "calling" ? "Calling" : "On call with"} <strong>{callPartnerName}</strong></span>
      </div>
      <div className="active-call-actions">
        {remoteMuted ? <MicOff size={14} className="remote-muted-icon" title="Other party is muted" /> : null}
        <NoiseModeButton noiseMode={noiseMode} onCycleNoiseMode={onCycleNoiseMode} />
        <button className="call-action-btn" type="button" onClick={toggleCamera} title={cameraEnabled ? "Turn camera off" : "Turn camera on"}>
          {cameraEnabled ? <Camera size={16} /> : <CameraOff size={16} />}
        </button>
        {remoteScreenStream && !isSharingScreen ? (
          <button className="call-action-btn" type="button" onClick={() => setViewingScreen(!viewingScreen)} title={viewingScreen ? "Back to chat" : "View screen"}>
            {viewingScreen ? <MessageCircle size={16} /> : <Monitor size={16} />}
          </button>
        ) : null}
        <button
          className="call-action-btn"
          type="button"
          onClick={toggleCallMute}
          title={callMuted ? "Unmute" : "Mute"}
        >
          {callMuted ? <MicOff size={16} /> : <Mic size={16} />}
        </button>
        <button
          className="call-action-btn"
          type="button"
          onClick={toggleScreenShare}
          title={isSharingScreen ? "Stop sharing" : "Share screen"}
        >
          {isSharingScreen ? <MonitorOff size={16} /> : <Monitor size={16} />}
        </button>
        <button className="call-action-btn call-end-btn" type="button" onClick={hangUp} title="End call">
          <PhoneOff size={16} />
        </button>
      </div>
    </div>
  );
}

export function GroupCallBar({
  audioContainerRef,
  participants,
  remoteScreenStream,
  isSharingScreen,
  viewingScreen,
  setViewingScreen,
  localMuted,
  toggleMute,
  toggleScreenShare,
  onLeave,
  mutes,
  canMute,
  onMuteParticipant,
  cameraEnabled,
  toggleCamera,
  noiseMode,
  onCycleNoiseMode,
  screenShareMaxQuality,
  setScreenShareMaxQuality,
  screenShareAutoQuality
}) {
  return (
    <div className="active-call-bar group-call-bar">
      <div ref={audioContainerRef} style={{ display: "none" }} />
      <div className="active-call-info">
        <Users size={15} />
        <span>Group call — <strong>{Object.keys(participants).length + 1}</strong> participant{Object.keys(participants).length + 1 === 1 ? "" : "s"}</span>
      </div>
      <div className="active-call-actions">
        <NoiseModeButton noiseMode={noiseMode} onCycleNoiseMode={onCycleNoiseMode} />
        <label className="screen-quality-control">
          <span>Max</span>
          <select value={screenShareMaxQuality} onChange={(event) => setScreenShareMaxQuality(event.target.value)} aria-label="Maximum screen share quality" title={isSharingScreen ? "Stop sharing to change the maximum quality." : "Maximum quality for your next screen share."} disabled={isSharingScreen}>
            <option value="auto">Auto ({screenShareAutoQuality === "low" ? "360p" : screenShareAutoQuality === "medium" ? "720p" : "1080p"})</option>
            <option value="low">360p</option>
            <option value="medium">720p</option>
            <option value="high">1080p</option>
          </select>
        </label>
        <button className="call-action-btn" type="button" onClick={toggleCamera} title={cameraEnabled ? "Turn camera off" : "Turn camera on"}>
          {cameraEnabled ? <Camera size={16} /> : <CameraOff size={16} />}
        </button>
        {remoteScreenStream && !isSharingScreen ? (
          <button className="call-action-btn" type="button" onClick={() => setViewingScreen(!viewingScreen)} title={viewingScreen ? "Back to chat" : "View screen"}>
            {viewingScreen ? <MessageCircle size={16} /> : <Monitor size={16} />}
          </button>
        ) : null}
        <button
          className="call-action-btn"
          type="button"
          onClick={toggleMute}
          title={localMuted ? "Unmute" : "Mute"}
        >
          {localMuted ? <MicOff size={16} /> : <Mic size={16} />}
        </button>
        <button
          className="call-action-btn"
          type="button"
          onClick={toggleScreenShare}
          title={isSharingScreen ? "Stop sharing" : "Share screen"}
        >
          {isSharingScreen ? <MonitorOff size={16} /> : <Monitor size={16} />}
        </button>
        <button className="call-action-btn call-end-btn" type="button" onClick={onLeave} title="Leave group call">
          <PhoneOff size={16} />
        </button>
      </div>
      {canMute && Object.keys(participants).length > 0 ? (
        <div className="group-call-participants">
          {Object.entries(participants).map(([uid, participant]) => {
            const isMuted = mutes?.[uid]?.muted === true;
            return (
              <div className="group-call-participant" key={uid}>
                <span className="group-call-participant-name">{participant.name}</span>
                <button
                  className="call-action-btn group-participant-mute-btn"
                  type="button"
                  onClick={() => onMuteParticipant(uid, participant.name, !isMuted)}
                  title={isMuted ? `Unmute ${participant.name}` : `Mute ${participant.name}`}
                >
                  {isMuted ? <MicOff size={13} /> : <Mic size={13} />}
                </button>
              </div>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}

export function ScreenViewer({
  screenSharedByName,
  onBack,
  screenVideoRef,
  canSelectQuality,
  screenReceiveQuality,
  setScreenReceiveQuality
}) {
  return (
    <div className="screen-view-container">
      <div className="screen-view-header">
        <span>{screenSharedByName ? `${screenSharedByName}'s screen` : "Screen share"}</span>
        {canSelectQuality ? (
          <label className="screen-quality-control screen-quality-control--viewer">
            <span>Receive</span>
            <select value={screenReceiveQuality} onChange={(event) => setScreenReceiveQuality(event.target.value)} aria-label="Preferred screen share quality">
              <option value="auto">Auto</option>
              <option value="low">360p</option>
              <option value="medium">720p</option>
              <option value="high">1080p</option>
            </select>
          </label>
        ) : null}
        <button className="screen-view-close-btn" type="button" onClick={onBack}>
          Back to chat
        </button>
      </div>
      <video ref={screenVideoRef} className="screen-view-video" autoPlay playsInline />
    </div>
  );
}
