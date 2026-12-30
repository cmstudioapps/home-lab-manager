// Câmera com oval pro bloqueio facial (cadastro e destrave), no
// desenho do ClasseID: oval 3/4, borda verde alinhado / âmbar torto
// ou vários / vermelha longe / neutra sem rosto. Frame JPEG base64
// vai pro main; foto nunca é salva.

export function createFaceCamera() {
  const wrap = document.createElement('div')
  wrap.className = 'face-camera'
  const video = document.createElement('video')
  video.autoplay = true
  video.playsInline = true
  video.muted = true
  wrap.appendChild(video)

  let stream = null

  async function start() {
    stream = await navigator.mediaDevices.getUserMedia({
      video: { width: { ideal: 640 }, height: { ideal: 853 }, facingMode: 'user' },
      audio: false
    })
    video.srcObject = stream
    await video.play().catch(() => {})
  }

  function stop() {
    stream?.getTracks().forEach((track) => track.stop())
    stream = null
    video.srcObject = null
  }

  /** Frame atual como data URL JPEG, ou null se a câmera não abriu. */
  function capture() {
    if (!stream || !video.videoWidth) return null
    const canvas = document.createElement('canvas')
    canvas.width = video.videoWidth
    canvas.height = video.videoHeight
    canvas.getContext('2d').drawImage(video, 0, 0)
    return canvas.toDataURL('image/jpeg', 0.85)
  }

  /** reason do main -> cor da borda do oval. */
  function setFeedback(reason) {
    wrap.dataset.state =
      reason === 'ok' ? 'ok'
        : reason === 'rosto-longe' ? 'far'
          : reason === 'fora-do-oval' || reason === 'multiple-faces' || reason === 'ambiguo' ? 'warn'
            : 'idle'
  }

  return { element: wrap, start, stop, capture, setFeedback }
}
