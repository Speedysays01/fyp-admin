// src/components/WebcamCapture/WebcamCapture.jsx
import React, { useRef, useState, useEffect } from "react";
import styles from "./WebcamCapture.module.css";

const WebcamCapture = ({ onClose, onCaptureComplete }) => {
  const videoRef = useRef(null);
  const canvasRef = useRef(null);
  const [images, setImages] = useState([]);

  useEffect(() => {
    // Start the webcam
    const startCamera = async () => {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ video: true });
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
        }
      } catch (err) {
        console.error("Error accessing webcam:", err);
        alert("Could not access the camera");
        onClose(); // Close on failure
      }
    };

    startCamera();

    return () => {
      // Cleanup on unmount
      if (videoRef.current?.srcObject) {
        videoRef.current.srcObject.getTracks().forEach((track) => track.stop());
      }
    };
  }, [onClose]);

  const captureImage = () => {
    const canvas = canvasRef.current;
    const video = videoRef.current;
    if (!canvas || !video) return;

    const ctx = canvas.getContext("2d");
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);

    canvas.toBlob((blob) => {
      if (blob) {
        const file = new File([blob], `face-${images.length + 1}.jpg`, { type: "image/jpeg" });
        const newImages = [...images, file];
        setImages(newImages);

        if (newImages.length === 2) {
          // Auto-close after 2 images
          onCaptureComplete(newImages);
          onClose();
        }
      }
    }, "image/jpeg");
  };

  return (
    <div className={styles.overlay}>
      <div className={styles.container}>
        <video ref={videoRef} autoPlay muted className={styles.video} />
        <canvas ref={canvasRef} className={styles.hiddenCanvas} />

        <button onClick={captureImage} className={styles.captureBtn}>
          Capture Photo ({images.length}/2)
        </button>

        <button onClick={onClose} className={styles.closeBtn}>Cancel</button>
      </div>
    </div>
  );
};

export default WebcamCapture;
