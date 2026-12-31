import {
  getStatus, setEnabled, setIdleMinutes, setPin, lockNow,
  unlockWithPin, enrollPerson, removePerson, verifyFace, checkFacePosition
} from './service.js'

export function buildFaceLockHandlers() {
  return {
    'facelock:getStatus': () => getStatus(),
    'facelock:setEnabled': (_event, enabled) => setEnabled(Boolean(enabled)),
    'facelock:setIdleMinutes': (_event, minutes) => setIdleMinutes(minutes),
    'facelock:setPin': (_event, pin) => setPin(pin),
    'facelock:lockNow': () => lockNow(),
    'facelock:unlockWithPin': (_event, pin) => unlockWithPin(pin),
    'facelock:enroll': (_event, name, frames) => enrollPerson(name, frames),
    'facelock:removePerson': (_event, id) => removePerson(id),
    'facelock:verify': (_event, frame) => verifyFace(frame),
    'facelock:checkPosition': (_event, frame) => checkFacePosition(frame)
  }
}
