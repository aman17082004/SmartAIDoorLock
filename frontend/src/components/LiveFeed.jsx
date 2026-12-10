import React, { useState, useRef, useEffect } from 'react'
import axios from 'axios'
import { useAuth } from '../context/AuthContext'

const LiveFeed = () => {
  const { user } = useAuth()
  const [isStreaming, setIsStreaming] = useState(false)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [verifying, setVerifying] = useState(false)
  const [result, setResult] = useState(null)

  const videoRef = useRef(null)
  const canvasRef = useRef(null)
  const streamRef = useRef(null)

  const API_BASE = (import.meta.env.VITE_API_URL || 'http://localhost:5000/api').replace(/\/api$/, '')

  // stop the camera when leaving the page
  useEffect(() => {
    return () => {
      if (streamRef.current) streamRef.current.getTracks().forEach((t) => t.stop())
      if (videoRef.current) {
        videoRef.current.pause()
        videoRef.current.srcObject = null
      }
    }
  }, [])

  const handleStartStream = async () => {
    setLoading(true)
    setError('')
    try {
      if (!navigator.mediaDevices?.getUserMedia) {
        throw new Error('Camera access is unavailable. Open this page over HTTPS or localhost and check your browser support.')
      }

      const stream = await navigator.mediaDevices.getUserMedia({ video: true })
      const video = videoRef.current
      if (!video) {
        stream.getTracks().forEach((track) => track.stop())
        throw new Error('Camera preview is not ready. Please try again.')
      }

      streamRef.current = stream
      video.srcObject = stream
      await video.play()
      setIsStreaming(true)
    } catch (err) {
      if (streamRef.current) streamRef.current.getTracks().forEach((track) => track.stop())
      streamRef.current = null
      if (videoRef.current) videoRef.current.srcObject = null

      const cameraErrors = {
        NotAllowedError: 'Camera permission was denied. Allow camera access in your browser settings and try again.',
        NotFoundError: 'No camera was found. Connect a camera and try again.',
        NotReadableError: 'The camera could not be opened. Close other apps using it and try again.',
        OverconstrainedError: 'The available camera does not meet the requested settings.',
        SecurityError: 'Camera access requires a secure page. Use HTTPS or localhost.'
      }
      setError(cameraErrors[err.name] || `Could not start the camera: ${err.message || 'Unknown error'}`)
      setIsStreaming(false)
    } finally {
      setLoading(false)
    }
  }

  const handleStopStream = () => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop())
      streamRef.current = null
    }
    if (videoRef.current) videoRef.current.srcObject = null
    setIsStreaming(false)
  }

  const handleCaptureVerify = async () => {
    setVerifying(true)
    setError('')
    setResult(null)
    try {
      if (!user) throw new Error('You are not logged in')
      const video = videoRef.current
      if (!video || !streamRef.current) throw new Error('Please Start Feed first')
      if (video.readyState < 2 || !video.videoWidth || !video.videoHeight) {
        throw new Error('The camera is still starting. Wait a moment and try again.')
      }

      const canvas = canvasRef.current
      canvas.width = video.videoWidth
      canvas.height = video.videoHeight
      const context = canvas.getContext('2d')
      if (!context) throw new Error('Could not prepare the captured frame')
      context.drawImage(video, 0, 0, canvas.width, canvas.height)

      const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.9))
      if (!blob) throw new Error('Could not capture a frame')

      const fd = new FormData()
      fd.append('photo', blob, 'capture.jpg')
      fd.append('userId', user.id)

      const res = await axios.post(`${API_BASE}/verify`, fd, {
        headers: { 'Content-Type': 'multipart/form-data' },
        withCredentials: true,
        timeout: 180000
      })
      setResult(res.data)
    } catch (err) {
      setError(err.response?.data?.message || err.message || 'Verification failed')
    } finally {
      setVerifying(false)
    }
  }

  return (
    <div className="space-y-8">
      <canvas ref={canvasRef} style={{ display: 'none' }} />

      {/* Header */}
      <div className="bg-white rounded-xl shadow-sm border border-slate-200 p-6">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-2xl font-bold text-slate-900">Live Camera Feed</h2>
            <p className="text-slate-600 mt-1">Monitor the camera and verify a visitor</p>
          </div>
          <svg className="w-8 h-8 text-slate-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 10l4.553-2.276A1 1 0 0121 8.618v6.764a1 1 0 01-1.447.894L15 14M5 18h8a2 2 0 002-2V8a2 2 0 00-2-2H5a2 2 0 00-2 2v8a2 2 0 002 2z" />
          </svg>
        </div>
      </div>

      {/* Controls */}
      <div className="bg-white rounded-xl shadow-sm border border-slate-200 p-6">
        <div className="flex gap-4 flex-wrap items-center">
          <button onClick={handleStartStream} disabled={isStreaming || loading}
            className="px-6 py-3 bg-green-600 hover:bg-green-700 disabled:bg-slate-400 text-white rounded-lg font-semibold transition-colors">
            {loading && !isStreaming ? 'Starting...' : 'Start Feed'}
          </button>
          <button onClick={handleStopStream} disabled={!isStreaming || loading}
            className="px-6 py-3 bg-red-600 hover:bg-red-700 disabled:bg-slate-400 text-white rounded-lg font-semibold transition-colors">
            Stop Feed
          </button>

          <span className="text-slate-300">|</span>

          <button onClick={handleCaptureVerify} disabled={verifying || !isStreaming}
            className="px-6 py-3 bg-slate-900 hover:bg-slate-800 disabled:bg-slate-400 text-white rounded-lg font-semibold transition-colors">
            {verifying ? 'Verifying...' : 'Capture & Verify'}
          </button>

          <div className={`px-4 py-3 rounded-lg font-semibold flex items-center gap-2 ${isStreaming ? 'bg-green-100 text-green-800' : 'bg-slate-100 text-slate-800'}`}>
            <div className={`w-3 h-3 rounded-full ${isStreaming ? 'bg-green-500 animate-pulse' : 'bg-slate-400'}`} />
            {isStreaming ? 'Stream Active' : 'Stream Inactive'}
          </div>
        </div>
      </div>

      {error && (
        <div className="bg-red-50 border border-red-200 rounded-xl p-6">
          <p className="text-red-800 text-sm">{error}</p>
        </div>
      )}

      {result && (
        <div className={`rounded-xl p-6 border ${result.decision === 'allowed' ? 'bg-green-50 border-green-200' : 'bg-red-50 border-red-200'}`}>
          <h4 className={`font-bold text-lg ${result.decision === 'allowed' ? 'text-green-800' : 'text-red-800'}`}>
            {result.decision === 'allowed' ? '✓ ACCESS ALLOWED' : '✗ ACCESS REJECTED'}
          </h4>
          <p className="text-slate-700 mt-1">Visitor: {result.visitorName}</p>
          {result.best_match && (
            <p className="text-slate-600 text-sm mt-1">
              Confidence: {((1 - result.best_match.distance) * 100).toFixed(1)}%
            </p>
          )}
        </div>
      )}

      {/* Video */}
      <div className="bg-white rounded-xl shadow-sm border border-slate-200 p-6 overflow-hidden">
        <h3 className="text-lg font-bold text-slate-900 mb-4">Camera Stream</h3>
        <div className="rounded-lg overflow-hidden bg-black flex items-center justify-center" style={{ aspectRatio: '16/9' }}>
          <video ref={videoRef} autoPlay playsInline muted
            style={{ width: '100%', height: '100%', objectFit: 'contain', display: isStreaming ? 'block' : 'none' }} />
          {!isStreaming && (
            <div className="text-center w-full">
              <svg className="w-16 h-16 mx-auto text-slate-600 mb-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 10l4.553-2.276A1 1 0 0121 8.618v6.764a1 1 0 01-1.447.894L15 14M5 18h8a2 2 0 002-2V8a2 2 0 00-2-2H5a2 2 0 00-2 2v8a2 2 0 002 2z" />
              </svg>
              <p className="text-slate-400 font-medium">Click "Start Feed" to view camera</p>
              <p className="text-slate-500 text-sm mt-2">Then use "Capture &amp; Verify" to check a visitor</p>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}

export default LiveFeed
