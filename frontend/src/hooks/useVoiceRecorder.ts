import { useCallback, useEffect, useRef, useState } from 'react'
import { transcribeSpeech } from '../lib/api/speechToText'

const VOICE_AUTO_STOP_MS = 60000
const VOICE_SEGMENT_MS = 3000
const VOICE_MIME_TYPES = [
  'audio/webm;codecs=opus',
  'audio/webm',
  'audio/mp4',
  'audio/ogg;codecs=opus',
]

/** Manage segmented microphone capture, audio level monitoring, and ordered speech transcription. */
export function useVoiceRecorder({
  onTranscript,
  onError,
  onStopped,
}: {
  onTranscript: (text: string) => void
  onError: (message: string) => void
  onStopped?: () => void
}) {
  const [recording, setRecording] = useState(false)
  const [transcribing, setTranscribing] = useState(false)
  const [voiceLevel, setVoiceLevel] = useState(0)

  const mediaRecorderRef = useRef<MediaRecorder | null>(null)
  const segmentChunksRef = useRef<Blob[]>([])
  const streamRef = useRef<MediaStream | null>(null)
  const recordingTimeoutRef = useRef<number | null>(null)
  const segmentTimeoutRef = useRef<number | null>(null)
  const audioContextRef = useRef<AudioContext | null>(null)
  const levelFrameRef = useRef<number | null>(null)
  const levelLastLogRef = useRef(0)
  const finishedRef = useRef(false)
  const hadTranscriptRef = useRef(false)
  const processingErrorRef = useRef(false)
  const pendingChunksRef = useRef(0)
  const recordedBytesRef = useRef(0)
  const segmentIndexRef = useRef(0)
  const nextTranscriptIndexRef = useRef(0)
  const transcriptQueueRef = useRef<Map<number, string>>(new Map())
  const stopRequestedRef = useRef(false)

  const callbacksRef = useRef({ onTranscript, onError, onStopped })
  callbacksRef.current = { onTranscript, onError, onStopped }

  const stopRecordingStream = useCallback(() => {
    if (recordingTimeoutRef.current) {
      window.clearTimeout(recordingTimeoutRef.current)
      recordingTimeoutRef.current = null
    }
    if (segmentTimeoutRef.current) {
      window.clearTimeout(segmentTimeoutRef.current)
      segmentTimeoutRef.current = null
    }
    streamRef.current?.getTracks().forEach((track) => track.stop())
    streamRef.current = null
    if (levelFrameRef.current) {
      window.cancelAnimationFrame(levelFrameRef.current)
      levelFrameRef.current = null
    }
    void audioContextRef.current?.close()
    audioContextRef.current = null
    setVoiceLevel(0)
  }, [])

  const flushTranscriptQueue = useCallback(() => {
    const orderedParts: string[] = []
    let nextIndex = nextTranscriptIndexRef.current
    while (transcriptQueueRef.current.has(nextIndex)) {
      const transcript = transcriptQueueRef.current.get(nextIndex)?.trim() || ''
      transcriptQueueRef.current.delete(nextIndex)
      if (transcript) orderedParts.push(transcript)
      nextIndex += 1
    }
    nextTranscriptIndexRef.current = nextIndex
    if (orderedParts.length > 0) {
      hadTranscriptRef.current = true
      callbacksRef.current.onTranscript(orderedParts.join(' '))
    }
  }, [])

  const settleProcessing = useCallback(() => {
    if (pendingChunksRef.current > 0) return
    setTranscribing(false)
    if (!finishedRef.current) return
    if (!processingErrorRef.current && !hadTranscriptRef.current) {
      const sizeKb = Math.round(recordedBytesRef.current / 1024)
      callbacksRef.current.onError(
        sizeKb > 0
          ? `No speech detected. Audio was recorded (${sizeKb} KB); check backend.log for speech-to-text details.`
          : 'No audio was recorded.',
      )
    }
    mediaRecorderRef.current = null
  }, [])

  const transcribeSegment = useCallback(async (blob: Blob, phase: 'segment' | 'final', sequence: number) => {
    if (blob.size <= 0) return
    recordedBytesRef.current += blob.size
    pendingChunksRef.current += 1
    setTranscribing(true)
    try {
      console.info('[voice-input] transcribing chunk', {
        phase,
        sequence,
        blobSize: blob.size,
        mimeType: blob.type || mediaRecorderRef.current?.mimeType || 'audio/webm',
      })
      const transcript = (await transcribeSpeech(blob)).text.trim()
      transcriptQueueRef.current.set(sequence, transcript)
      flushTranscriptQueue()
      if (!transcript) {
        console.info('[voice-input] empty transcript chunk', { phase, blobSize: blob.size })
      }
    } catch (error) {
      processingErrorRef.current = true
      transcriptQueueRef.current.set(sequence, '')
      flushTranscriptQueue()
      callbacksRef.current.onError(error instanceof Error ? error.message : 'Voice transcription failed')
    } finally {
      pendingChunksRef.current = Math.max(0, pendingChunksRef.current - 1)
      settleProcessing()
    }
  }, [flushTranscriptQueue, settleProcessing])

  const finishRecording = useCallback(() => {
    finishedRef.current = true
    stopRecordingStream()
    console.info('[voice-input] recording stopped', {
      recordedBytes: recordedBytesRef.current,
      pendingChunks: pendingChunksRef.current,
      hadTranscript: hadTranscriptRef.current,
    })
    settleProcessing()
    callbacksRef.current.onStopped?.()
  }, [settleProcessing, stopRecordingStream])

  const startLevelMonitor = useCallback((stream: MediaStream) => {
    const AudioContextCtor = window.AudioContext
      || (window as typeof window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
    if (!AudioContextCtor) return
    const audioContext = new AudioContextCtor()
    const source = audioContext.createMediaStreamSource(stream)
    const analyser = audioContext.createAnalyser()
    analyser.fftSize = 1024
    source.connect(analyser)
    audioContextRef.current = audioContext
    const samples = new Uint8Array(analyser.fftSize)
    const tick = () => {
      analyser.getByteTimeDomainData(samples)
      let sumSquares = 0
      let peak = 0
      for (const sample of samples) {
        const normalized = (sample - 128) / 128
        sumSquares += normalized * normalized
        peak = Math.max(peak, Math.abs(normalized))
      }
      const rms = Math.sqrt(sumSquares / samples.length)
      setVoiceLevel(Math.min(1, peak))
      const now = Date.now()
      if (now - levelLastLogRef.current > 2000) {
        levelLastLogRef.current = now
        console.info('[voice-input] mic level', {
          rms: Number(rms.toFixed(4)),
          peak: Number(peak.toFixed(4)),
          state: audioContext.state,
        })
      }
      levelFrameRef.current = window.requestAnimationFrame(tick)
    }
    void audioContext.resume()
    tick()
  }, [])

  const stopVoiceInput = useCallback(() => {
    stopRequestedRef.current = true
    if (segmentTimeoutRef.current) {
      window.clearTimeout(segmentTimeoutRef.current)
      segmentTimeoutRef.current = null
    }
    const recorder = mediaRecorderRef.current
    if (recorder?.state === 'recording') {
      recorder.stop()
    } else {
      setRecording(false)
      finishRecording()
    }
  }, [finishRecording])

  const startSegmentRecorder = useCallback((stream: MediaStream, mimeType?: string) => {
    if (stopRequestedRef.current) return
    const recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream)
    mediaRecorderRef.current = recorder
    segmentChunksRef.current = []
    recorder.ondataavailable = (event) => {
      console.debug('[voice-input] segment data', {
        size: event.data.size,
        type: event.data.type || recorder.mimeType || 'unknown',
      })
      if (event.data.size > 0) segmentChunksRef.current.push(event.data)
    }
    recorder.onstop = () => {
      if (segmentTimeoutRef.current) {
        window.clearTimeout(segmentTimeoutRef.current)
        segmentTimeoutRef.current = null
      }
      const chunks = segmentChunksRef.current
      segmentChunksRef.current = []
      const blob = new Blob(chunks, { type: recorder.mimeType || mimeType || 'audio/webm' })
      const phase = stopRequestedRef.current ? 'final' : 'segment'
      if (blob.size > 0) {
        const sequence = segmentIndexRef.current
        segmentIndexRef.current += 1
        void transcribeSegment(blob, phase, sequence)
      }
      if (stopRequestedRef.current) {
        setRecording(false)
        finishRecording()
        return
      }
      startSegmentRecorder(stream, mimeType)
    }
    recorder.onerror = () => {
      stopRequestedRef.current = true
      setRecording(false)
      stopRecordingStream()
      callbacksRef.current.onError('Voice recording failed.')
    }
    recorder.start()
    segmentTimeoutRef.current = window.setTimeout(() => {
      if (recorder.state === 'recording') recorder.stop()
    }, VOICE_SEGMENT_MS)
  }, [finishRecording, stopRecordingStream, transcribeSegment])

  const startVoiceInput = useCallback(async () => {
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      callbacksRef.current.onError('Voice input is not available in this browser.')
      return
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
      streamRef.current = stream
      const [audioTrack] = stream.getAudioTracks()
      const permissionStatus = await navigator.permissions?.query?.({ name: 'microphone' as PermissionName }).catch(() => null)
      console.info('[voice-input] microphone stream granted', {
        permission: permissionStatus?.state || 'unknown',
        trackLabel: audioTrack?.label || 'unknown',
        trackEnabled: audioTrack?.enabled,
        trackMuted: audioTrack?.muted,
        trackReadyState: audioTrack?.readyState,
        settings: audioTrack?.getSettings?.(),
      })
      const supportedMimeType = VOICE_MIME_TYPES.find((mimeType) => MediaRecorder.isTypeSupported(mimeType))
      finishedRef.current = false
      hadTranscriptRef.current = false
      processingErrorRef.current = false
      pendingChunksRef.current = 0
      recordedBytesRef.current = 0
      segmentIndexRef.current = 0
      nextTranscriptIndexRef.current = 0
      transcriptQueueRef.current.clear()
      stopRequestedRef.current = false
      console.info('[voice-input] recording started', {
        mimeType: supportedMimeType || 'browser-default',
      })
      setRecording(true)
      startLevelMonitor(stream)
      startSegmentRecorder(stream, supportedMimeType)
      recordingTimeoutRef.current = window.setTimeout(() => {
        stopVoiceInput()
      }, VOICE_AUTO_STOP_MS)
    } catch (error) {
      stopRecordingStream()
      const message = error instanceof Error ? error.message : ''
      const permissionDenied = error instanceof DOMException
        && ['NotAllowedError', 'SecurityError', 'PermissionDeniedError'].includes(error.name)
      console.error('[voice-input] microphone access failed', {
        name: error instanceof Error ? error.name : '',
        message,
      })
      callbacksRef.current.onError(
        permissionDenied
          ? 'Microphone access was denied. Enable microphone permission for Monaw in Windows privacy settings, then restart the app.'
          : message || 'Microphone permission was not granted.',
      )
    }
  }, [startLevelMonitor, startSegmentRecorder, stopRecordingStream, stopVoiceInput])

  useEffect(() => () => {
    if (recordingTimeoutRef.current) window.clearTimeout(recordingTimeoutRef.current)
    if (segmentTimeoutRef.current) window.clearTimeout(segmentTimeoutRef.current)
    if (levelFrameRef.current) window.cancelAnimationFrame(levelFrameRef.current)
    void audioContextRef.current?.close()
    const recorder = mediaRecorderRef.current
    if (recorder) recorder.onstop = null
    if (recorder?.state === 'recording') recorder.stop()
    streamRef.current?.getTracks().forEach((track) => track.stop())
  }, [])

  return { recording, transcribing, voiceLevel, startVoiceInput, stopVoiceInput }
}
