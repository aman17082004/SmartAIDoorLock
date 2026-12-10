"""
Python deepface microservice for 1:N face matching
Runs on port 5001, provides /match endpoint
Uses DeepFace.find() for efficient 1:N matching
Includes MJPEG video streaming for live camera feed
"""
from flask import Flask, request, jsonify, Response
import os
import tempfile
import uuid
from deepface import DeepFace
import pandas as pd
import cv2
import threading
import time
from queue import Queue
import platform

app = Flask(__name__)

# Global variables for streaming
cap = None
frame_queue = Queue(maxsize=1)
streaming_active = False
stream_thread = None


def init_camera(camera_index=0, max_retries=2):
    """Open + verify the camera in the CALLING thread.
    Tries DirectShow first on Windows (most reliable), with device-index fallback."""
    global cap

    if platform.system() == 'Windows':
        backends = [cv2.CAP_DSHOW, -1, cv2.CAP_MSMF]
        indices = [camera_index, camera_index + 1]
    else:
        backends = [cv2.CAP_V4L2, -1]
        indices = [camera_index]

    for index in indices:
        for backend in backends:
            for attempt in range(max_retries):
                try:
                    if backend == -1:
                        cap = cv2.VideoCapture(index)
                    else:
                        cap = cv2.VideoCapture(index, backend)

                    if cap is None or not cap.isOpened():
                        print(f"[CAM] index={index} backend={backend}: failed to open")
                        if cap:
                            cap.release()
                        cap = None
                        time.sleep(0.3)
                        continue

                    # Warm-up: only accept a camera that actually delivers a frame
                    grabbed = None
                    for _ in range(10):
                        ret, frame = cap.read()
                        if ret and frame is not None:
                            grabbed = frame
                            break
                        time.sleep(0.1)

                    if grabbed is None:
                        print(f"[CAM] index={index} backend={backend}: opened but delivered no frames")
                        cap.release()
                        cap = None
                        time.sleep(0.3)
                        continue

                    cap.set(cv2.CAP_PROP_FRAME_WIDTH, 640)
                    cap.set(cv2.CAP_PROP_FRAME_HEIGHT, 480)
                    cap.set(cv2.CAP_PROP_FPS, 15)
                    print(f"[CAM] OK index={index} backend={backend}")
                    return cap
                except Exception as e:
                    print(f"[CAM] index={index} backend={backend}: error {e}")
                    if cap:
                        try:
                            cap.release()
                        except Exception:
                            pass
                    cap = None
                    time.sleep(0.3)

    print("[CAM] FATAL: no working camera found")
    return None


def capture_frames():
    """Background thread: open the camera HERE (same thread that reads it) and push frames."""
    global cap, frame_queue, streaming_active

    print("[STREAM] capture thread started")
    if cap is None:
        cap = init_camera()
        if cap is None:
            print("[STREAM] no camera available; stopping")
            streaming_active = False
            return

    consecutive_errors = 0
    while streaming_active:
        try:
            ret, frame = cap.read()
            if ret and frame is not None:
                consecutive_errors = 0
                try:
                    frame_queue.get_nowait()
                except Exception:
                    pass
                frame_queue.put(frame)
            else:
                consecutive_errors += 1
                if consecutive_errors <= 5:
                    print(f"[STREAM] failed to read frame (#{consecutive_errors})")
                if consecutive_errors > 30:
                    print("[STREAM] too many failures; stopping")
                    break
        except Exception as e:
            consecutive_errors += 1
            if consecutive_errors <= 5:
                print(f"[STREAM] read exception: {e}")
            if consecutive_errors > 30:
                break
        time.sleep(0.033)

    print("[STREAM] capture thread exiting")


def generate_frames():
    """Generator function for MJPEG stream"""
    first_frame = True
    while streaming_active:
        try:
            frame = frame_queue.get(timeout=1)

            ret, buffer = cv2.imencode('.jpg', frame)
            if not ret:
                continue

            frame_bytes = buffer.tobytes()

            if first_frame:
                yield b'--frame\r\n'
                first_frame = False

            yield (b'Content-Type: image/jpeg\r\n'
                   b'Content-Length: ' + str(len(frame_bytes)).encode() + b'\r\n'
                   b'Connection: close\r\n\r\n')
            yield frame_bytes
            yield b'\r\n--frame\r\n'
        except Exception as e:
            print(f"Error in generate_frames: {e}")
            continue


@app.route('/match', methods=['POST'])
def match_face():
    """
    Accepts multipart form with:
    - probe_image: captured photo from camera
    - reference_folder: path to folder with visitor reference photos

    Returns 1:N matching results using DeepFace.find()
    """
    try:
        if 'probe_image' not in request.files:
            return jsonify({'success': False, 'message': 'No probe_image provided'}), 400

        probe_file = request.files['probe_image']
        reference_folder = request.form.get('reference_folder')

        if not reference_folder or not os.path.isdir(reference_folder):
            return jsonify({'success': False, 'message': 'Invalid reference_folder'}), 400

        reference_images = [
            f for f in os.listdir(reference_folder)
            if f.lower().endswith(('.jpg', '.jpeg', '.png'))
        ]

        if not reference_images:
            return jsonify({
                'success': True,
                'message': 'No reference images found',
                'matches': [],
                'best_match': None
            }), 200

        temp_dir = tempfile.gettempdir()
        probe_filename = f"probe_{uuid.uuid4()}.jpg"
        probe_path = os.path.join(temp_dir, probe_filename)
        probe_file.save(probe_path)

        if not os.path.exists(probe_path):
            return jsonify({'success': False, 'message': 'Failed to save probe image'}), 400

        try:
            results = DeepFace.find(
                img_path=probe_path,
                db_path=reference_folder,
                model_name="ArcFace",
                distance_metric="cosine",
                enforce_detection=False,
                silent=True
            )

            matches = []
            if results and len(results) > 0:
                df = results[0]
                if not df.empty:
                    for idx, row in df.iterrows():
                        matches.append({
                            'reference_image': os.path.basename(row['identity']),
                            'distance': float(row['distance']),
                            'threshold': 0.6,
                            'verified': float(row['distance']) < 0.6
                        })

            matches = sorted(matches, key=lambda x: x['distance'])

            return jsonify({
                'success': True,
                'message': 'Matching completed',
                'matches': matches,
                'best_match': matches[0] if matches else None
            }), 200

        finally:
            try:
                if os.path.exists(probe_path):
                    os.remove(probe_path)
            except Exception as cleanup_err:
                print(f"Warning: Could not clean up temp file {probe_path}: {cleanup_err}")

    except Exception as e:
        print(f"Error in match_face: {str(e)}")
        return jsonify({'success': False, 'message': str(e)}), 500


@app.route('/health', methods=['GET'])
def health():
    return jsonify({'status': 'ok', 'service': 'deepface-microservice'}), 200


@app.route('/start_stream', methods=['POST'])
def start_stream():
    """Start video streaming (camera is opened inside the capture thread)."""
    global streaming_active, stream_thread

    if streaming_active:
        return jsonify({'success': False, 'message': 'Stream already running'}), 400

    streaming_active = True
    stream_thread = threading.Thread(target=capture_frames, daemon=True)
    stream_thread.start()
    return jsonify({'success': True, 'message': 'Stream starting'}), 200


@app.route('/stop_stream', methods=['POST'])
def stop_stream():
    """Stop video streaming."""
    global streaming_active, cap, stream_thread

    streaming_active = False
    if stream_thread is not None:
        stream_thread.join(timeout=2)

    if cap is not None:
        try:
            cap.release()
        except Exception:
            pass
        cap = None

    try:
        frame_queue.get_nowait()
    except Exception:
        pass

    return jsonify({'success': True, 'message': 'Stream stopped'}), 200


@app.route('/video_feed')
def video_feed():
    """Video streaming endpoint (MJPEG)"""
    if not streaming_active:
        return jsonify({'error': 'Stream not active'}), 400

    response = Response(
        generate_frames(),
        mimetype='multipart/x-mixed-replace; boundary=frame'
    )
    response.headers['Cache-Control'] = 'no-cache, no-store, must-revalidate'
    response.headers['Pragma'] = 'no-cache'
    response.headers['Expires'] = '0'
    return response


if __name__ == '__main__':
    from flask_cors import CORS
    CORS(app)
    app.run(host='0.0.0.0', port=5001, debug=False, threaded=True)