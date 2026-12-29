import { useEffect, useMemo, useRef, useState } from 'react'
import { apiFetch } from '../lib/apiFetch'
import { useError } from './ErrorHandler'

const DEFAULT_ICE_SERVERS = [{ urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] }]
const CALLER_TYPES = new Set(['patient', 'facility', 'admin'])
const RECONNECT_WINDOW_MS = 360 * 1000
const RECONNECT_INTERVAL_MS = 3000
const VIDEO_MAX_BITRATE = 2_500_000
const VIDEO_MEDIUM_BITRATE = 1_350_000
const VIDEO_LOW_BITRATE = 700_000
const AUDIO_MAX_BITRATE = 72 * 1000
const CLEAN_AUDIO_CONSTRAINTS = {
  echoCancellation: { ideal: true },
  noiseSuppression: { ideal: true },
  autoGainControl: { ideal: true },
  channelCount: { ideal: 1, max: 1 },
  sampleRate: { ideal: 48000 },
}

const REMOTE_SPEAKER_VOLUME = 0.72

function VideoChatPanel({ consultationId, userId, userType, patientId, doctorId, sessionProof = '', autoStart = false, onEndCall }) {
  const { addError } = useError()
  const localVideoRef = useRef(null)
  const remoteVideoRef = useRef(null)
  const peerRef = useRef(null)
  const videoSenderRef = useRef(null)
  const streamRef = useRef(null)
  const audioContextRef = useRef(null)
  const remoteAudioContextRef = useRef(null)
  const remoteAudioSourceRef = useRef(null)
  const remoteAudioGainRef = useRef(null)
  const remoteStreamRef = useRef(null)
  const rawAudioTracksRef = useRef([])
  const pendingIceRef = useRef([])
  const reconnectTimerRef = useRef(null)
  const reconnectStartedAtRef = useRef(null)
  const reconnectAttemptRef = useRef(0)
  const signalFailureCountRef = useRef(0)
  const lastSignalSeqRef = useRef(0)
  const processedSignalsRef = useRef(new Set())
  const iceServersRef = useRef(DEFAULT_ICE_SERVERS)
  const makingOfferRef = useRef(false)
  const ignoreOfferRef = useRef(false)
  const callStartedRef = useRef(false)
  const callStartedAtRef = useRef(null)
  const audioOnlyModeRef = useRef(false)
  const remoteAudioMutedRef = useRef(true)
  const [callStarted, setCallStarted] = useState(false)
  const [connecting, setConnecting] = useState(false)
  const [audioMuted, setAudioMuted] = useState(false)
  const [remoteAudioMuted, setRemoteAudioMuted] = useState(true)
  const [videoMuted, setVideoMuted] = useState(false)
  const [status, setStatus] = useState('Ready')
  const [connectionState, setConnectionState] = useState('new')
  const [iceState, setIceState] = useState('new')
  const [remoteSeen, setRemoteSeen] = useState(false)
  const [remoteAudioEnhanced, setRemoteAudioEnhanced] = useState(false)
  const [recoverySeconds, setRecoverySeconds] = useState(0)
  const [joinRequests, setJoinRequests] = useState([])
  const [networkMode, setNetworkMode] = useState('standard')
  const [turnConfigured, setTurnConfigured] = useState(false)
  const [audioOnlyMode, setAudioOnlyMode] = useState(false)

  const roomId = String(consultationId || '').trim()
  const participantId = String(userId || doctorId || patientId || userType || '').trim()
  const shouldCreateOffer = CALLER_TYPES.has(String(userType || '').toLowerCase())
  const politePeer = !shouldCreateOffer

  const mediaProfile = useMemo(() => {
    const conn = navigator.connection || navigator.mozConnection || navigator.webkitConnection
    const type = String(conn?.effectiveType || '').toLowerCase()
    if (conn?.saveData || type.includes('2g')) {
      return { mode: 'data saver', width: 640, height: 360, frameRate: 18, bitrate: VIDEO_LOW_BITRATE }
    }
    if (type.includes('3g')) {
      return { mode: 'balanced', width: 960, height: 540, frameRate: 24, bitrate: VIDEO_MEDIUM_BITRATE }
    }
    return { mode: 'HD', width: 1280, height: 720, frameRate: 30, bitrate: VIDEO_MAX_BITRATE }
  }, [])

  const isClosedPeer = (peer) => {
    return !peer || peer.signalingState === 'closed' || peer.connectionState === 'closed'
  }

  const resetPeerOnly = () => {
    peerRef.current?.close()
    peerRef.current = null
    videoSenderRef.current = null
    pendingIceRef.current = []
    if (remoteVideoRef.current) remoteVideoRef.current.srcObject = null
    closeRemoteAudio()
    remoteStreamRef.current = null
    setConnectionState('new')
    setIceState('new')
    setRemoteSeen(false)
  }

  const closeRemoteAudio = () => {
    remoteAudioGainRef.current = null
    remoteAudioSourceRef.current = null
    remoteAudioContextRef.current?.close?.().catch(() => null)
    remoteAudioContextRef.current = null
    setRemoteAudioEnhanced(false)
  }

  const clearReconnectTimer = () => {
    window.clearTimeout(reconnectTimerRef.current)
    reconnectTimerRef.current = null
    reconnectStartedAtRef.current = null
    reconnectAttemptRef.current = 0
    setRecoverySeconds(0)
  }

  const normalizeSignalPayload = (payload) => {
    if (!payload) return {}
    if (typeof payload.toJSON === 'function') return payload.toJSON()
    if (typeof RTCSessionDescription !== 'undefined' && payload instanceof RTCSessionDescription) {
      return { type: payload.type, sdp: payload.sdp }
    }
    if (typeof RTCIceCandidate !== 'undefined' && payload instanceof RTCIceCandidate) {
      return payload.toJSON()
    }
    return typeof payload === 'object' ? { ...payload } : { value: payload }
  }

  const cleanSessionDescription = (payload) => ({
    type: payload?.type,
    sdp: payload?.sdp,
  })

  const cleanIceCandidate = (payload) => ({
    candidate: payload?.candidate,
    sdpMid: payload?.sdpMid ?? null,
    sdpMLineIndex: payload?.sdpMLineIndex ?? null,
    usernameFragment: payload?.usernameFragment,
  })

  const loadIceServers = async () => {
    try {
      const params = new URLSearchParams({ roomId, userId: participantId, userType: String(userType || '') })
      const response = await apiFetch(`/api/video/ice-servers?${params.toString()}`, {
        headers: { 'x-session-proof': sessionProof },
      })
      const data = await response.json().catch(() => ({}))
      if (response.ok && Array.isArray(data.iceServers) && data.iceServers.length > 0) {
        iceServersRef.current = data.iceServers
        setTurnConfigured(Boolean(data.turnConfigured))
      }
    } catch {
      iceServersRef.current = DEFAULT_ICE_SERVERS
      setTurnConfigured(false)
    }
  }

  const flushPendingIce = async (peer) => {
    if (!peer?.remoteDescription) return
    const candidates = pendingIceRef.current.splice(0)
    for (const candidate of candidates) {
      try {
        await peer.addIceCandidate(new RTCIceCandidate(candidate))
      } catch {
        // Ignore stale ICE candidates from previous browser attempts.
      }
    }
  }

  const sendSignal = async (type, payload) => {
    if (!roomId || !participantId) return
    const signalPayload = normalizeSignalPayload(payload)
    const response = await apiFetch('/api/video-signal', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-session-proof': sessionProof },
      body: JSON.stringify({
        roomId,
        senderId: participantId,
        senderType: userType,
        type,
        payload: {
          ...signalPayload,
          roomId,
          senderId: participantId,
          sentAt: new Date().toISOString(),
        },
      }),
    })
    const data = await response.json().catch(() => ({}))
    if (!response.ok) throw new Error(data.error || 'Could not send consultation signal')
  }

  const tuneSenderQuality = async (sender, track) => {
    if (!sender || !track) return
    try {
      const parameters = sender.getParameters()
      parameters.encodings = parameters.encodings || [{}]
      const [encoding] = parameters.encodings
      if (track.kind === 'video') {
        encoding.maxBitrate = mediaProfile.bitrate
        encoding.maxFramerate = mediaProfile.frameRate
        encoding.scaleResolutionDownBy = 1
        parameters.degradationPreference = 'maintain-framerate'
      }
      if (track.kind === 'audio') {
        encoding.maxBitrate = AUDIO_MAX_BITRATE
        parameters.degradationPreference = 'maintain-framerate'
      }
      await sender.setParameters(parameters)
    } catch {
      // Some browsers do not allow sender parameter changes after negotiation.
    }
  }

  const announceJoin = async () => {
    await sendSignal('join_request', {
      requestedAt: new Date().toISOString(),
      userType,
      patientId,
      doctorId,
      mediaMode: audioOnlyModeRef.current ? 'audio' : 'video',
    })
  }

  const acceptJoin = async (request = joinRequests[0]) => {
    const requestedAudioOnly = request?.payload?.mediaMode === 'audio'
    audioOnlyModeRef.current = requestedAudioOnly
    setAudioOnlyMode(requestedAudioOnly)
    await sendSignal('join_accept', {
      acceptedAt: new Date().toISOString(),
      doctorId,
      patientId,
      mediaMode: requestedAudioOnly ? 'audio' : 'video',
    })
    await startCall({ audioOnly: requestedAudioOnly })
  }

  const createManagedAudioTrack = (stream) => {
    const [rawAudioTrack] = stream.getAudioTracks()
    if (!rawAudioTrack) return null
    const AudioContextCtor = window.AudioContext || window.webkitAudioContext
    if (!AudioContextCtor) return rawAudioTrack

    try {
      const audioContext = new AudioContextCtor()
      const source = audioContext.createMediaStreamSource(new MediaStream([rawAudioTrack]))
      const highPass = audioContext.createBiquadFilter()
      highPass.type = 'highpass'
      highPass.frequency.value = 90

      const presence = audioContext.createBiquadFilter()
      presence.type = 'peaking'
      presence.frequency.value = 2800
      presence.Q.value = 0.8
      presence.gain.value = 2.2

      const lowPass = audioContext.createBiquadFilter()
      lowPass.type = 'lowpass'
      lowPass.frequency.value = 7600

      const compressor = audioContext.createDynamicsCompressor()
      compressor.threshold.value = -30
      compressor.knee.value = 20
      compressor.ratio.value = 4
      compressor.attack.value = 0.008
      compressor.release.value = 0.18

      const gain = audioContext.createGain()
      gain.gain.value = 0.9

      const destination = audioContext.createMediaStreamDestination()
      source.connect(highPass)
      highPass.connect(presence)
      presence.connect(lowPass)
      lowPass.connect(compressor)
      compressor.connect(gain)
      gain.connect(destination)
      audioContextRef.current = audioContext
      rawAudioTracksRef.current = [rawAudioTrack]
      return destination.stream.getAudioTracks()[0] || rawAudioTrack
    } catch {
      return rawAudioTrack
    }
  }

  const attachLocalStream = async () => {
    if (streamRef.current) return streamRef.current
    const constraints = {
      audio: CLEAN_AUDIO_CONSTRAINTS,
      ...(audioOnlyModeRef.current ? {} : { video: {
        facingMode: { ideal: 'user' },
        width: { ideal: mediaProfile.width },
        height: { ideal: mediaProfile.height },
        frameRate: { ideal: Math.min(24, mediaProfile.frameRate), max: mediaProfile.frameRate },
      } }),
    }
    const stream = await navigator.mediaDevices.getUserMedia(constraints)
    setNetworkMode(audioOnlyModeRef.current ? 'voice' : mediaProfile.mode)
    stream.getAudioTracks().forEach((track) => {
      track.applyConstraints?.(CLEAN_AUDIO_CONSTRAINTS).catch(() => null)
    })
    const managedAudioTrack = createManagedAudioTrack(stream)
    const managedStream = new MediaStream([
      ...stream.getVideoTracks(),
      ...(managedAudioTrack ? [managedAudioTrack] : stream.getAudioTracks()),
    ])
    streamRef.current = managedStream
    if (localVideoRef.current) localVideoRef.current.srcObject = managedStream
    return managedStream
  }

  const pauseLocalVideoForVitalCamera = async () => {
    const peer = peerRef.current
    const sender = videoSenderRef.current || peer?.getSenders?.().find((item) => item.track?.kind === 'video')
    try {
      await sender?.replaceTrack?.(null)
    } catch {
      // ignore if browser does not allow replacing with null
    }
    const oldVideoTracks = streamRef.current?.getVideoTracks?.() || []
    oldVideoTracks.forEach((track) => track.stop())
    const audioTracks = streamRef.current?.getAudioTracks?.() || []
    streamRef.current = audioTracks.length ? new MediaStream(audioTracks) : null
    if (localVideoRef.current) localVideoRef.current.srcObject = streamRef.current
    setVideoMuted(true)
    setStatus('Video paused for vital capture')
  }

  const prepareRemoteAudio = (remoteStream) => {
    if (!remoteStream || remoteStreamRef.current === remoteStream) return
    closeRemoteAudio()
    remoteStreamRef.current = remoteStream
    const AudioContextCtor = window.AudioContext || window.webkitAudioContext
    if (!AudioContextCtor) {
      setRemoteAudioEnhanced(false)
      return
    }

    try {
      const audioContext = new AudioContextCtor()
      const source = audioContext.createMediaStreamSource(remoteStream)
      const highPass = audioContext.createBiquadFilter()
      highPass.type = 'highpass'
      highPass.frequency.value = 85

      const voicePresence = audioContext.createBiquadFilter()
      voicePresence.type = 'peaking'
      voicePresence.frequency.value = 2600
      voicePresence.Q.value = 0.9
      voicePresence.gain.value = 2.6

      const lowPass = audioContext.createBiquadFilter()
      lowPass.type = 'lowpass'
      lowPass.frequency.value = 7200

      const compressor = audioContext.createDynamicsCompressor()
      compressor.threshold.value = -28
      compressor.knee.value = 18
      compressor.ratio.value = 3.4
      compressor.attack.value = 0.01
      compressor.release.value = 0.18

      const gain = audioContext.createGain()
      gain.gain.value = remoteAudioMutedRef.current ? 0 : REMOTE_SPEAKER_VOLUME

      source.connect(highPass)
      highPass.connect(voicePresence)
      voicePresence.connect(lowPass)
      lowPass.connect(compressor)
      compressor.connect(gain)
      gain.connect(audioContext.destination)

      remoteAudioContextRef.current = audioContext
      remoteAudioSourceRef.current = source
      remoteAudioGainRef.current = gain
      setRemoteAudioEnhanced(true)
      if (remoteAudioMutedRef.current) audioContext.suspend?.().catch(() => null)
    } catch {
      remoteAudioContextRef.current = null
      remoteAudioSourceRef.current = null
      remoteAudioGainRef.current = null
      setRemoteAudioEnhanced(false)
    }
  }

  const refreshFrontCamera = async () => {
    if (!callStarted || audioOnlyModeRef.current) return
    try {
      const nextStream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: { ideal: 'user' },
          width: { ideal: mediaProfile.width },
          height: { ideal: mediaProfile.height },
          frameRate: { ideal: Math.min(24, mediaProfile.frameRate), max: mediaProfile.frameRate },
        },
        audio: false,
      })
      const [nextVideoTrack] = nextStream.getVideoTracks()
      if (!nextVideoTrack) return

      const oldVideoTracks = streamRef.current?.getVideoTracks?.() || []
      const peer = peerRef.current
      const sender = videoSenderRef.current || peer?.getSenders?.().find((item) => item.track?.kind === 'video')
      if (sender) {
        await sender.replaceTrack(nextVideoTrack)
        videoSenderRef.current = sender
        await tuneSenderQuality(sender, nextVideoTrack)
      }

      const audioTracks = streamRef.current?.getAudioTracks?.() || []
      const combinedStream = new MediaStream([...audioTracks, nextVideoTrack])
      oldVideoTracks.forEach((track) => track.stop())
      streamRef.current = combinedStream
      if (localVideoRef.current) localVideoRef.current.srcObject = combinedStream
      setVideoMuted(false)
      setStatus((current) => (current === 'Closed' ? 'Ready' : current))
    } catch (error) {
      addError(error.message || 'Could not switch back to the front camera.', 'warning')
    }
  }

  const createPeer = async () => {
    if (peerRef.current && !isClosedPeer(peerRef.current)) return peerRef.current
    resetPeerOnly()
    const peer = new RTCPeerConnection({
      iceServers: iceServersRef.current,
      bundlePolicy: 'max-bundle',
      iceCandidatePoolSize: 4,
    })
    peerRef.current = peer

    peer.onicecandidate = (event) => {
      if (event.candidate) void sendSignal('ice', event.candidate.toJSON?.() || event.candidate)
    }
    peer.onicecandidateerror = () => {
      if (!turnConfigured) setStatus('Connection is trying STUN. Add TURN for stricter mobile networks.')
    }
    peer.onnegotiationneeded = async () => {
      if (!callStartedRef.current || !shouldCreateOffer) return
      await createOffer()
    }
    peer.ontrack = (event) => {
      const [remoteStream] = event.streams
      if (remoteVideoRef.current && remoteStream) {
        remoteVideoRef.current.srcObject = remoteStream
        remoteVideoRef.current.muted = true
        remoteVideoRef.current.volume = 0
        prepareRemoteAudio(remoteStream)
        setRemoteSeen(true)
        setStatus('Connected')
      }
    }
    peer.onconnectionstatechange = () => {
      const state = peer.connectionState
      setConnectionState(state || 'unknown')
      if (state === 'connected') {
        clearReconnectTimer()
        signalFailureCountRef.current = 0
        setStatus('Connected')
      }
      if (state === 'failed' || state === 'disconnected') {
        scheduleReconnect()
      }
      if (state === 'closed') setStatus('Closed')
    }
    peer.oniceconnectionstatechange = () => {
      setIceState(peer.iceConnectionState || 'unknown')
      if (peer.iceConnectionState === 'connected' || peer.iceConnectionState === 'completed') {
        clearReconnectTimer()
      }
      if (peer.iceConnectionState === 'failed' || peer.iceConnectionState === 'disconnected') {
        scheduleReconnect()
      }
    }

    const stream = await attachLocalStream()
    stream.getTracks().forEach((track) => {
      if (!isClosedPeer(peer)) {
        const sender = peer.addTrack(track, stream)
        if (track.kind === 'video') videoSenderRef.current = sender
        void tuneSenderQuality(sender, track)
      }
    })
    return peer
  }

  const sendReconnectSignals = async () => {
    await sendSignal('ready', {
      readyAt: new Date().toISOString(),
      doctorId,
      patientId,
      reconnect: true,
      mediaMode: audioOnlyModeRef.current ? 'audio' : 'video',
    })
    if (shouldCreateOffer) {
      await announceJoin()
      await createOffer({ iceRestart: true })
    }
  }

  const reconnectNow = async () => {
    if (!callStartedRef.current) return
    reconnectStartedAtRef.current = reconnectStartedAtRef.current || Date.now()
    setStatus('Reconnecting now')
    try {
      const peer = peerRef.current
      peer?.restartIce?.()
      if (!peer || peer.connectionState === 'failed' || peer.connectionState === 'closed') {
        resetPeerOnly()
        await createPeer()
      }
      await sendReconnectSignals()
      scheduleReconnect()
    } catch (error) {
      addError(error.message || 'Reconnect failed. Trying again automatically.', 'warning')
      scheduleReconnect()
    }
  }

  const scheduleReconnect = () => {
    if (!callStartedRef.current) return
    if (!reconnectStartedAtRef.current) reconnectStartedAtRef.current = Date.now()
    const elapsedMs = Date.now() - reconnectStartedAtRef.current
    const secondsLeft = Math.max(0, Math.ceil((RECONNECT_WINDOW_MS - elapsedMs) / 1000))
    setRecoverySeconds(secondsLeft)
    setStatus(`Reconnecting (${secondsLeft}s left)`)
    if (elapsedMs > RECONNECT_WINDOW_MS) {
      window.clearTimeout(reconnectTimerRef.current)
      reconnectTimerRef.current = null
      setStatus('Reconnect window expired. Reopen room if network is back.')
      return
    }
    if (reconnectTimerRef.current) return
    reconnectTimerRef.current = window.setTimeout(async () => {
      reconnectTimerRef.current = null
      if (!callStartedRef.current) return
      if (Date.now() - reconnectStartedAtRef.current > RECONNECT_WINDOW_MS) {
        setStatus('Reconnect window expired. Reopen room if network is back.')
        return
      }
      reconnectAttemptRef.current += 1
      setRecoverySeconds(Math.max(0, Math.ceil((RECONNECT_WINDOW_MS - (Date.now() - reconnectStartedAtRef.current)) / 1000)))
      try {
        const peer = peerRef.current
        peer?.restartIce?.()
        if (peer?.connectionState === 'failed') {
          resetPeerOnly()
          await createPeer()
        }
        await sendReconnectSignals()
        scheduleReconnect()
      } catch {
        scheduleReconnect()
      }
    }, RECONNECT_INTERVAL_MS)
  }

  const createOffer = async ({ iceRestart = false } = {}) => {
    const peer = await createPeer()
    if (isClosedPeer(peer)) return
    if (makingOfferRef.current) return
    try {
      makingOfferRef.current = true
      if (peer.signalingState !== 'stable') {
        await peer.setLocalDescription({ type: 'rollback' }).catch(() => null)
      }
      const offer = await peer.createOffer({
        offerToReceiveAudio: true,
        offerToReceiveVideo: !audioOnlyModeRef.current,
        iceRestart,
      })
      await peer.setLocalDescription(offer)
      await sendSignal('offer', peer.localDescription || offer)
      setStatus('Waiting for other participant')
    } finally {
      makingOfferRef.current = false
    }
  }

  const handleSignal = async (signal) => {
    if (!signal?.id || processedSignalsRef.current.has(signal.id)) return
    processedSignalsRef.current.add(signal.id)

    if (signal.type === 'join_accept' && shouldCreateOffer && callStarted) {
      audioOnlyModeRef.current = signal.payload?.mediaMode === 'audio'
      setAudioOnlyMode(audioOnlyModeRef.current)
      resetPeerOnly()
      await createOffer({ iceRestart: true })
      setStatus(audioOnlyModeRef.current ? 'Voice call connected' : 'Doctor joined. Reconnecting remote video')
      return
    }

    if (signal.type === 'join_request' || signal.type === 'join_accept' || signal.type === 'ready') return

    if (signal.type === 'vitals_update') {
      window.dispatchEvent(new CustomEvent('globaldoc:vitals-updated', {
        detail: {
          consultationId: roomId,
          vital: signal.payload?.vital || null,
          senderType: signal.sender_type || signal.payload?.senderType || '',
        },
      }))
      return
    }

    const peer = await createPeer()
    if (isClosedPeer(peer)) return

    if (signal.type === 'offer') {
      const offerCollision = makingOfferRef.current || peer.signalingState !== 'stable'
      ignoreOfferRef.current = !politePeer && offerCollision
      if (ignoreOfferRef.current) return

      if (offerCollision) {
        await peer.setLocalDescription({ type: 'rollback' }).catch(() => null)
      }
      await peer.setRemoteDescription(new RTCSessionDescription(cleanSessionDescription(signal.payload)))
      const answer = await peer.createAnswer()
      await peer.setLocalDescription(answer)
      await sendSignal('answer', peer.localDescription || answer)
      await flushPendingIce(peer)
      setStatus('Answer sent')
      return
    }

    if (signal.type === 'answer' && peer.signalingState === 'have-local-offer') {
      await peer.setRemoteDescription(new RTCSessionDescription(cleanSessionDescription(signal.payload)))
      await flushPendingIce(peer)
      setStatus('Connected')
      return
    }

    if (signal.type === 'ice') {
      if (!signal.payload?.candidate) return
      if (!peer.remoteDescription) {
        pendingIceRef.current.push(cleanIceCandidate(signal.payload))
        return
      }
      try {
        await peer.addIceCandidate(new RTCIceCandidate(cleanIceCandidate(signal.payload)))
      } catch {
        if (!ignoreOfferRef.current) {
          // Candidate may belong to an already-closed negotiation attempt.
        }
      }
    }
  }

  const pollJoinRequests = async () => {
    if (!roomId || !participantId || callStarted || shouldCreateOffer) return
    const response = await apiFetch(`/api/video-signal?roomId=${encodeURIComponent(roomId)}&senderId=${encodeURIComponent(participantId)}&senderType=${encodeURIComponent(userType || '')}&since=0&type=join_request`, {
      headers: { 'x-session-proof': sessionProof },
    })
    const data = await response.json().catch(() => ({}))
    const signals = Array.isArray(data.signals) ? data.signals : []
    const latestBySender = new Map()
    signals.forEach((signal) => latestBySender.set(signal.sender_id, signal))
    setJoinRequests([...latestBySender.values()].sort((a, b) => Number(b.seq || 0) - Number(a.seq || 0)))
  }

  const pollSignals = async () => {
    if (!roomId || !participantId || !callStarted) return
    try {
      const response = await apiFetch(`/api/video-signal?roomId=${encodeURIComponent(roomId)}&senderId=${encodeURIComponent(participantId)}&senderType=${encodeURIComponent(userType || '')}&since=${lastSignalSeqRef.current}`, {
        headers: { 'x-session-proof': sessionProof },
      })
      if (!response.ok) throw new Error('Video signaling is temporarily unavailable')
      const data = await response.json().catch(() => ({}))
      signalFailureCountRef.current = 0
      const signals = Array.isArray(data.signals) ? data.signals : []
      for (const signal of signals) {
        lastSignalSeqRef.current = Math.max(lastSignalSeqRef.current, Number(signal.seq || 0))
        await handleSignal(signal)
      }
    } catch (error) {
      signalFailureCountRef.current += 1
      if (signalFailureCountRef.current >= 2) scheduleReconnect()
      throw error
    }
  }

  const startCall = async ({ audioOnly = audioOnlyModeRef.current } = {}) => {
    if (!roomId) {
      addError('Select or start a consultation before opening video.', 'warning')
      return
    }
    if (!participantId) {
      addError('Missing participant identity for video call.', 'warning')
      return
    }

    setConnecting(true)
    try {
      clearReconnectTimer()
      audioOnlyModeRef.current = Boolean(audioOnly)
      setAudioOnlyMode(Boolean(audioOnly))
      await loadIceServers()
      await createPeer()
      callStartedRef.current = true
      callStartedAtRef.current = callStartedAtRef.current || Date.now()
      setCallStarted(true)
      await sendSignal('ready', {
        readyAt: new Date().toISOString(),
        doctorId,
        patientId,
        mediaMode: audioOnlyModeRef.current ? 'audio' : 'video',
      })
      setStatus(audioOnlyModeRef.current
        ? (shouldCreateOffer ? 'Starting voice call' : 'Waiting for voice call')
        : (shouldCreateOffer ? 'Creating room' : 'Waiting for patient or facility'))
      if (shouldCreateOffer) {
        await announceJoin()
        await createOffer()
      }
      addError(audioOnlyModeRef.current
        ? 'Secure voice room opened. Allow microphone access when prompted.'
        : 'Secure video room opened. Allow camera and microphone access when prompted.', 'success')
    } catch (error) {
      callStartedRef.current = false
      setCallStarted(false)
      addError(error.message || 'Unable to start the video call.', 'error')
      setStatus('Could not start')
    } finally {
      setConnecting(false)
    }
  }

  const endCall = () => {
    clearReconnectTimer()
    peerRef.current?.close()
    peerRef.current = null
    videoSenderRef.current = null
    streamRef.current?.getTracks().forEach((track) => track.stop())
    streamRef.current = null
    rawAudioTracksRef.current.forEach((track) => track.stop())
    rawAudioTracksRef.current = []
    audioContextRef.current?.close?.().catch(() => null)
    audioContextRef.current = null
    closeRemoteAudio()
    remoteStreamRef.current = null
    if (localVideoRef.current) localVideoRef.current.srcObject = null
    if (remoteVideoRef.current) remoteVideoRef.current.srcObject = null
    setCallStarted(false)
    callStartedRef.current = false
    callStartedAtRef.current = null
    setAudioMuted(false)
    setRemoteAudioMuted(true)
    remoteAudioMutedRef.current = true
    setVideoMuted(false)
    audioOnlyModeRef.current = false
    setAudioOnlyMode(false)
    setStatus('Closed')
  }

  const handleManualEndCall = () => {
    const elapsedSeconds = callStartedAtRef.current
      ? Math.max(0, Math.ceil((Date.now() - callStartedAtRef.current) / 1000))
      : 0
    const elapsedMinutes = elapsedSeconds > 0 ? Math.ceil(elapsedSeconds / 60) : 0
    endCall()
    onEndCall?.({ elapsedMinutes, elapsedSeconds })
  }

  useEffect(() => {
    lastSignalSeqRef.current = 0
    processedSignalsRef.current = new Set()
    if (peerRef.current || streamRef.current) {
      endCall()
      setStatus('Ready')
    }
    audioOnlyModeRef.current = false
    setAudioOnlyMode(false)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [roomId, participantId])

  const toggleAudio = () => {
    const next = !audioMuted
    streamRef.current?.getAudioTracks().forEach((track) => {
      track.enabled = !next
    })
    setAudioMuted(next)
  }

  const toggleVideo = () => {
    const next = !videoMuted
    streamRef.current?.getVideoTracks().forEach((track) => {
      track.enabled = !next
    })
    setVideoMuted(next)
  }

  const toggleRemoteAudio = () => {
    const next = !remoteAudioMuted
    remoteAudioMutedRef.current = next
    if (remoteAudioGainRef.current) remoteAudioGainRef.current.gain.value = next ? 0 : REMOTE_SPEAKER_VOLUME
    if (remoteAudioContextRef.current) {
      if (next) remoteAudioContextRef.current.suspend?.().catch(() => null)
      else remoteAudioContextRef.current.resume?.().catch(() => null)
    }
    if (remoteVideoRef.current) {
      remoteVideoRef.current.muted = remoteAudioEnhanced || next
      remoteVideoRef.current.volume = remoteAudioEnhanced || next ? 0 : REMOTE_SPEAKER_VOLUME
    }
    setRemoteAudioMuted(next)
  }

  useEffect(() => {
    void loadIceServers()
    const conn = navigator.connection || navigator.mozConnection || navigator.webkitConnection
    const handleNetworkChange = () => {
      const type = String(conn?.effectiveType || '').toLowerCase()
      if (conn?.saveData || type.includes('2g')) setNetworkMode('data saver')
      else if (type.includes('3g')) setNetworkMode('balanced')
      else setNetworkMode(mediaProfile.mode)
    }
    conn?.addEventListener?.('change', handleNetworkChange)
    return () => conn?.removeEventListener?.('change', handleNetworkChange)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    if (autoStart && !callStarted && !connecting && roomId && participantId) {
      void startCall()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoStart, roomId, participantId])

  useEffect(() => {
    if (!callStarted) return undefined
    const interval = window.setInterval(() => {
      void pollSignals().catch(() => scheduleReconnect())
    }, document.hidden ? 1800 : 900)
    void pollSignals().catch(() => scheduleReconnect())
    return () => window.clearInterval(interval)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [callStarted, roomId, participantId])

  useEffect(() => {
    const resumeSignals = () => {
      if (callStartedRef.current && document.visibilityState === 'visible') {
        audioContextRef.current?.resume?.().catch(() => null)
        if (!remoteAudioMutedRef.current) remoteAudioContextRef.current?.resume?.().catch(() => null)
        const peer = peerRef.current
        if (peer && (peer.connectionState === 'failed' || peer.connectionState === 'disconnected')) {
          void reconnectNow()
        }
        void pollSignals().catch(() => scheduleReconnect())
      }
    }
    const resumeNetwork = () => {
      const peer = peerRef.current
      if (navigator.onLine && callStartedRef.current && peer
        && (peer.connectionState === 'failed' || peer.connectionState === 'disconnected')) {
        void reconnectNow()
      }
    }
    document.addEventListener('visibilitychange', resumeSignals)
    window.addEventListener('online', resumeNetwork)
    return () => {
      document.removeEventListener('visibilitychange', resumeSignals)
      window.removeEventListener('online', resumeNetwork)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    if (callStarted || shouldCreateOffer || !roomId || !participantId) return undefined
    const interval = window.setInterval(() => {
      void pollJoinRequests().catch(() => null)
    }, 3000)
    void pollJoinRequests().catch(() => null)
    return () => window.clearInterval(interval)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [callStarted, shouldCreateOffer, roomId, participantId])

  useEffect(() => () => endCall(), [])

  useEffect(() => {
    const handleVitalCameraStarted = () => {
      void pauseLocalVideoForVitalCamera()
    }
    const handleVitalCameraFinished = () => {
      void refreshFrontCamera()
    }
    window.addEventListener('globaldoc:vital-camera-started', handleVitalCameraStarted)
    window.addEventListener('globaldoc:vital-camera-finished', handleVitalCameraFinished)
    return () => {
      window.removeEventListener('globaldoc:vital-camera-started', handleVitalCameraStarted)
      window.removeEventListener('globaldoc:vital-camera-finished', handleVitalCameraFinished)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [callStarted])

  useEffect(() => {
    const handleOnline = () => {
      if (callStartedRef.current) {
        reconnectStartedAtRef.current = reconnectStartedAtRef.current || Date.now()
        void sendReconnectSignals().catch(() => scheduleReconnect())
      }
    }
    const handleOffline = () => {
      if (callStartedRef.current) scheduleReconnect()
    }
    window.addEventListener('online', handleOnline)
    window.addEventListener('offline', handleOffline)
    return () => {
      window.removeEventListener('online', handleOnline)
      window.removeEventListener('offline', handleOffline)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    const handleChatVoiceAction = (event) => {
      const detail = event.detail || {}
      if (String(detail.roomId || '') !== roomId) return
      if (detail.action === 'toggle-mic' && callStartedRef.current) {
        toggleAudio()
        return
      }
      if (detail.action === 'toggle-speaker' && callStartedRef.current) {
        toggleRemoteAudio()
        return
      }
      if (detail.action === 'end' && callStartedRef.current) {
        endCall()
        return
      }
      audioOnlyModeRef.current = true
      setAudioOnlyMode(true)
      if (detail.action === 'start' && shouldCreateOffer && !callStartedRef.current) {
        void startCall({ audioOnly: true })
      } else if (detail.action === 'accept' && !shouldCreateOffer && joinRequests.length > 0) {
        void acceptJoin(joinRequests[0]).catch((error) => addError(error.message || 'Could not accept the voice call.', 'error'))
      }
    }
    window.addEventListener('globaldoc:consultation-voice-action', handleChatVoiceAction)
    return () => window.removeEventListener('globaldoc:consultation-voice-action', handleChatVoiceAction)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [roomId, shouldCreateOffer, joinRequests, audioMuted, remoteAudioMuted, callStarted])

  useEffect(() => {
    if (!audioOnlyMode) return
    const state = callStarted
      ? connectionState === 'connected' ? 'connected' : status.toLowerCase().startsWith('reconnecting') ? 'reconnecting' : 'connecting'
      : status === 'Closed' ? 'closed' : 'ready'
    window.dispatchEvent(new CustomEvent('globaldoc:consultation-voice-state', {
      detail: { roomId, state, audioMuted, remoteAudioMuted },
    }))
  }, [roomId, audioOnlyMode, callStarted, connectionState, status, audioMuted, remoteAudioMuted])

  return (
    <div className="space-y-6">
      <div className="rounded-3xl border border-slate-200 bg-white p-6 shadow-xl shadow-slate-200/50">
        <div className="flex flex-col gap-5 lg:flex-row lg:items-center lg:justify-between">
          <div>
            <p className="text-xs font-black uppercase tracking-[0.18em] text-brand-700">Secure browser consultation room</p>
            <h2 className="mt-1 text-2xl font-bold text-slate-900">{audioOnlyMode ? 'Live audio consultation' : 'Video and audio consultation'}</h2>
            <p className="mt-2 text-sm text-slate-500">Remote sound starts muted. Enable the speaker when ready; voice is filtered for lower feedback and clearer speech.</p>
            <div className="mt-4 grid gap-2 text-xs font-semibold text-slate-600 sm:grid-cols-2 lg:grid-cols-4">
              <span className="rounded-2xl bg-slate-50 px-3 py-2 ring-1 ring-slate-100">Room: {roomId || 'None'}</span>
              <span className="rounded-2xl bg-slate-50 px-3 py-2 ring-1 ring-slate-100">Status: {status}</span>
              <span className="rounded-2xl bg-slate-50 px-3 py-2 ring-1 ring-slate-100">Peer: {connectionState}</span>
              <span className="rounded-2xl bg-slate-50 px-3 py-2 ring-1 ring-slate-100">ICE: {iceState}</span>
              {recoverySeconds > 0 && (
                <span className="rounded-2xl bg-amber-50 px-3 py-2 text-amber-800 ring-1 ring-amber-100">
                  Auto reconnect: {recoverySeconds}s
                </span>
              )}
            </div>
          </div>
          <div className="flex flex-wrap gap-3">
            {!shouldCreateOffer && !callStarted && joinRequests.length > 0 && (
              <button
                type="button"
                onClick={() => acceptJoin(joinRequests[0]).catch((error) => addError(error.message, 'error'))}
                disabled={connecting}
                className="rounded-full bg-emerald-600 px-5 py-3 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
              >
                {joinRequests[0]?.payload?.mediaMode === 'audio' ? 'Accept voice call' : 'Accept patient in room'}
              </button>
            )}
            <button
              type="button"
              onClick={startCall}
              disabled={connecting || callStarted}
              className="rounded-full bg-brand-700 px-5 py-3 text-sm font-semibold text-white hover:bg-brand-600 disabled:opacity-50"
            >
              {callStarted ? (audioOnlyMode ? 'Voice room open' : 'Room open') : connecting ? 'Opening...' : 'Open Video Room'}
            </button>
            {callStarted && (
              <>
                <button type="button" onClick={toggleAudio} className="rounded-full bg-slate-900 px-5 py-3 text-sm font-semibold text-white hover:bg-slate-800">
                  {audioMuted ? 'Unmute' : 'Mute'}
                </button>
                {!audioOnlyMode && <button type="button" onClick={toggleVideo} className="rounded-full bg-slate-900 px-5 py-3 text-sm font-semibold text-white hover:bg-slate-800">
                  {videoMuted ? 'Camera on' : 'Camera off'}
                </button>}
                <button type="button" onClick={toggleRemoteAudio} className="rounded-full bg-slate-100 px-5 py-3 text-sm font-semibold text-slate-800 hover:bg-slate-200">
                  {remoteAudioMuted ? 'Enable clear speaker' : 'Mute speaker'}
                </button>
                <button type="button" onClick={reconnectNow} className="rounded-full bg-indigo-600 px-5 py-3 text-sm font-semibold text-white hover:bg-indigo-700">
                  Reconnect
                </button>
                {!audioOnlyMode && <button type="button" onClick={refreshFrontCamera} className="rounded-full bg-slate-100 px-5 py-3 text-sm font-semibold text-slate-800 hover:bg-slate-200">
                  Refresh camera
                </button>}
                <button type="button" onClick={handleManualEndCall} className="rounded-full bg-red-600 px-5 py-3 text-sm font-semibold text-white hover:bg-red-700">
                  End Call
                </button>
              </>
            )}
          </div>
        </div>
        {!shouldCreateOffer && !callStarted && joinRequests.length > 0 && (
          <div className="mt-4 rounded-2xl border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-900">
            A patient or facility is waiting in this room. Press <span className="font-bold">Accept patient in room</span> to join.
          </div>
        )}
        <div className="mt-4 grid gap-3 text-xs font-semibold text-slate-600 sm:grid-cols-3">
          <div className="rounded-2xl bg-slate-50 px-4 py-3 ring-1 ring-slate-100">
            Media mode: <span className="text-slate-900">{audioOnlyMode ? 'audio only' : networkMode}</span>
          </div>
          <div className="rounded-2xl bg-slate-50 px-4 py-3 ring-1 ring-slate-100">
            Relay support: <span className={turnConfigured ? 'text-emerald-700' : 'text-amber-700'}>{turnConfigured ? 'TURN enabled' : 'STUN only'}</span>
          </div>
          <div className="rounded-2xl bg-slate-50 px-4 py-3 ring-1 ring-slate-100">
            Speaker: <span className="text-slate-900">{remoteAudioMuted ? 'muted' : remoteAudioEnhanced ? 'enhanced' : 'browser audio'}</span>
          </div>
        </div>
      </div>

      {audioOnlyMode ? (
        <div className="grid gap-4 sm:grid-cols-2">
          <video ref={remoteVideoRef} autoPlay playsInline muted={remoteAudioEnhanced || remoteAudioMuted} className="hidden" aria-hidden="true" />
          <div className="rounded-3xl bg-slate-950 p-8 text-center text-white shadow-xl shadow-slate-200/50">
            <p className="text-xs font-black uppercase tracking-[0.18em] text-cyan-200">Remote participant</p>
            <p className="mt-3 text-lg font-bold">{remoteSeen ? 'Connected' : 'Waiting to connect'}</p>
            <p className="mt-2 text-sm text-slate-300">{connectionState} · ICE {iceState}</p>
          </div>
          <div className="rounded-3xl bg-slate-100 p-8 text-center text-slate-900 shadow-xl shadow-slate-200/50">
            <p className="text-xs font-black uppercase tracking-[0.18em] text-brand-700">Your microphone</p>
            <p className="mt-3 text-lg font-bold">{audioMuted ? 'Muted' : 'Microphone is on'}</p>
            <p className="mt-2 text-sm text-slate-600">You can keep using the consultation chat during the call.</p>
          </div>
        </div>
      ) : <div className="grid gap-4 lg:grid-cols-[1.35fr_0.65fr]">
        <div className="overflow-hidden rounded-3xl bg-slate-950 shadow-xl shadow-slate-200/50 ring-1 ring-slate-800">
          <div className="flex items-center justify-between border-b border-white/10 px-4 py-3 text-sm font-semibold text-white">
            <span>Remote participant</span>
            <span className={`rounded-full px-3 py-1 text-xs ${remoteSeen ? 'bg-emerald-500/20 text-emerald-200' : 'bg-amber-500/20 text-amber-100'}`}>
              {remoteSeen ? 'Remote connected' : 'Waiting for remote'}
            </span>
          </div>
          <video ref={remoteVideoRef} autoPlay playsInline muted={remoteAudioEnhanced || remoteAudioMuted} className="aspect-video w-full bg-slate-950 object-cover" />
        </div>
        <div className="overflow-hidden rounded-3xl bg-slate-950 shadow-xl shadow-slate-200/50 ring-1 ring-slate-800">
          <div className="border-b border-white/10 px-4 py-3 text-sm font-semibold text-white">You</div>
          <video ref={localVideoRef} autoPlay playsInline muted className="aspect-video w-full bg-slate-950 object-cover" />
        </div>
      </div>}
    </div>
  )
}

export default VideoChatPanel
