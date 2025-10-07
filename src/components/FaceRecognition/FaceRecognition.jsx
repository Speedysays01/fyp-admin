import React, { useEffect, useRef, useState } from "react";
import axios from "axios";
import { toast, ToastContainer } from "react-toastify";
import "react-toastify/dist/ReactToastify.css";
import "./FaceRecognition.css";

const FaceRecognition = () => {
  const videoRef = useRef(null);
  const canvasRef = useRef(null);
  const [scriptLoaded, setScriptLoaded] = useState(false);

  // Track face stability
  const recognizedFaces = useRef({}); // { label: timestamp }
  const faceTimers = useRef({}); // { label: true if attendance marked }

  // Load face-api script dynamically
  useEffect(() => {
    const script = document.createElement("script");
    script.src = "/face-api.min.js";
    script.async = true;
    script.onload = () => setScriptLoaded(true);
    document.body.appendChild(script);
  }, []);

  // Load models and start recognition
  useEffect(() => {
    if (!scriptLoaded) return;

    const loadModelsAndStart = async () => {
      console.log("Loading models...");
      await Promise.all([
        window.faceapi.nets.tinyFaceDetector.loadFromUri("/models"),
        window.faceapi.nets.faceLandmark68Net.loadFromUri("/models"),
        window.faceapi.nets.faceRecognitionNet.loadFromUri("/models")
      ]);
      console.log("Models loaded ✅");

      // Fetch faces from backend
      let facesData = [];
      try {
        const res = await axios.get("http://localhost:5000/api/admin/faces");
        facesData = res.data;
        console.log("✅ Loaded faces from DB:", facesData);
      } catch (err) {
        console.error("❌ Error fetching faces:", err);
      }

      // Start webcam and detection
      startWebcam();
      startFaceDetection(facesData);
    };

    loadModelsAndStart();
  }, [scriptLoaded]);

  // Start webcam
  const startWebcam = () => {
    if (videoRef.current) {
      navigator.mediaDevices
        .getUserMedia({ video: true })
        .then((stream) => {
          videoRef.current.srcObject = stream;
          videoRef.current.play();
        })
        .catch((err) => console.error("Error accessing webcam:", err));
    }
  };

  // Python anti-spoofing check: send captured face image as Blob
  const verifyImageFromBlob = async (blob) => {
    try {
      const formData = new FormData();
      formData.append("file", blob, "face.jpg");

      const response = await axios.post(
        "http://localhost:8000/predict",
        formData,
        { headers: { "Content-Type": "multipart/form-data" } }
      );

      return response.data.result; // "Real" or "Spoof"
    } catch (err) {
      console.error("❌ Error verifying live face:", err.response?.data || err.message);
      return "Spoof"; // Fail-safe
    }
  };

  // Call backend to mark attendance with adminAuthenticity
  const markAttendance = async (label, faceBlob) => {
    try {
      const adminAuthenticity = await verifyImageFromBlob(faceBlob);
      const res = await axios.post("http://localhost:5000/api/admin/attendance", {
        label,
        adminAuthenticity
      });

      if (adminAuthenticity === "Real") {
        toast.success(`${label} is authenticated successfully!`);
      } else {
        toast.error(`${label} detected as spoof! Attendance not marked.`);
          const esp32IP = "http://192.168.47.37/ledRed"; // Replace with your ESP32 static IP
        try {
          await axios.get(esp32IP);
          console.log("✅ LED triggered on ESP32");
        } catch (ledErr) {
          console.error("❌ Failed to trigger ESP32 LED:", ledErr.message);
        }
      }
    } catch (err) {
      console.error("Error marking attendance:", err);
      toast.error(`Failed to mark attendance for ${label}`);
    }
  };

  // Generate labeled face descriptors
  const getLabeledFaceDescriptions = async (faces) => {
    if (!faces || faces.length === 0) {
      console.warn("⚠️ No face data found in DB!");
      return [];
    }

    const realFaces = faces.filter((face) => face.authenticity === "Real");

    return Promise.all(
      realFaces.map(async (person) => {
        const descriptors = [];

        for (const imgUrl of person.images) {
          try {
            const img = await window.faceapi.fetchImage(imgUrl);
            const detection = await window.faceapi
              .detectSingleFace(img, new window.faceapi.TinyFaceDetectorOptions())
              .withFaceLandmarks()
              .withFaceDescriptor();

            if (!detection) {
              console.warn(`No face detected for ${person.label} (${imgUrl})`);
              continue;
            }
            descriptors.push(detection.descriptor);
          } catch (err) {
            console.error(`Error processing ${person.label}:`, err);
          }
        }

        return new window.faceapi.LabeledFaceDescriptors(person.label, descriptors);
      })
    );
  };

  // Crop face from video
  const cropFaceFromVideo = (box) => {
    const tempCanvas = document.createElement("canvas");
    tempCanvas.width = box.width;
    tempCanvas.height = box.height;
    const ctx = tempCanvas.getContext("2d");
    ctx.drawImage(
      videoRef.current,
      box.x,
      box.y,
      box.width,
      box.height,
      0,
      0,
      box.width,
      box.height
    );
    return new Promise((resolve) => {
      tempCanvas.toBlob(resolve, "image/jpeg");
    });
  };

  // Start live detection
  const startFaceDetection = async (facesData) => {
    const labeledDescriptors = await getLabeledFaceDescriptions(facesData);
    if (labeledDescriptors.length === 0) return;

    const faceMatcher = new window.faceapi.FaceMatcher(labeledDescriptors, 0.6);

    const displaySize = {
      width: videoRef.current.width,
      height: videoRef.current.height
    };
    window.faceapi.matchDimensions(canvasRef.current, displaySize);

    const detect = async () => {
      if (!videoRef.current || videoRef.current.paused || videoRef.current.ended) {
        requestAnimationFrame(detect);
        return;
      }

      const detections = await window.faceapi
        .detectAllFaces(videoRef.current, new window.faceapi.TinyFaceDetectorOptions())
        .withFaceLandmarks()
        .withFaceDescriptors();

      const resized = window.faceapi.resizeResults(detections, displaySize);
      const ctx = canvasRef.current.getContext("2d");
      ctx.clearRect(0, 0, canvasRef.current.width, canvasRef.current.height);

      for (const detection of resized) {
        const bestMatch = faceMatcher.findBestMatch(detection.descriptor);
        const label = bestMatch.label;

        // Draw bounding box
        const box = detection.detection.box;
        const drawBox = new window.faceapi.draw.DrawBox(box, { label: bestMatch.toString() });
        drawBox.draw(canvasRef.current);

        // Attendance logic: mark after stable for 3 seconds
        if (label !== "unknown") {
          const now = Date.now();
          if (!recognizedFaces.current[label]) {
            recognizedFaces.current[label] = now;
          } else {
            const elapsed = now - recognizedFaces.current[label];
            if (elapsed >= 3000 && !faceTimers.current[label]) {
              faceTimers.current[label] = true; // prevent multiple calls

              // Crop live face from video and verify
              const faceBlob = await cropFaceFromVideo(box);
              markAttendance(label, faceBlob);
            }
          }
        }
      }

      requestAnimationFrame(detect);
    };

    detect();
  };

  return (
    <div>
      <h2>Exam Hall Face Authentication</h2>
      <div style={{ position: "relative" }}>
        <video
          ref={videoRef}
          width="600"
          height="450"
          crossOrigin="anonymous"
          autoPlay
          muted
          style={{ position: "absolute", top: 0, left: 0 }}
        />
        <canvas
          ref={canvasRef}
          width="600"
          height="450"
          style={{ position: "absolute", top: 0, left: 0 }}
        />
      </div>
      <ToastContainer position="top-right" autoClose={3000} hideProgressBar />
    </div>
  );
};

export default FaceRecognition;






















// // FaceRecognition.jsx
// import React, { useEffect, useRef, useState } from "react";
// import "./FaceRecognition.css"; 
// const FaceRecognition = () => {
//   const videoRef = useRef(null);
//   const canvasRef = useRef(null);
//   const [scriptLoaded, setScriptLoaded] = useState(false);

//   useEffect(() => {
//     // Dynamically add face-api script to DOM
//     const script = document.createElement("script");
//     script.src = "/face-api.min.js"; // Make sure this path is correct
//     script.async = true;
//     script.onload = () => setScriptLoaded(true);
//     document.body.appendChild(script);
//   }, []);

//   useEffect(() => {
//     if (!scriptLoaded) return;

//     const loadModels = async () => {
//       await window.faceapi.nets.ssdMobilenetv1.loadFromUri("/models");
//       await window.faceapi.nets.faceRecognitionNet.loadFromUri("/models");
//       await window.faceapi.nets.faceLandmark68Net.loadFromUri("/models");
//       startWebcam();
//       startFaceDetection();
//     };

//     loadModels();
//   }, [scriptLoaded]);

// //   const startWebcam = () => {
// //     const esp32CamUrl = "http://192.168.30.202:81/stream";
// //     if (videoRef.current) {
// //       videoRef.current.src = esp32CamUrl;
// //       videoRef.current.setAttribute("crossorigin", "anonymous");
// //     }
// //   };

// const startWebcam = () => {
//   if (videoRef.current) {
//     navigator.mediaDevices
//       .getUserMedia({ video: true })
//       .then((stream) => {
//         videoRef.current.srcObject = stream;
//         videoRef.current.play();
//       })
//       .catch((err) => {
//         console.error("Error accessing webcam:", err);
//       });
//   }
// };


//   const getLabeledFaceDescriptions = async () => {
//     const labels = ["akanksha", "paras", "surabhi"];
//     return Promise.all(
//       labels.map(async (label) => {
//         const descriptions = [];

//         for (let i = 1; i <= 2; i++) {
//           try {
//             const img = await window.faceapi.fetchImage(
//               `/labels/${label}/${i}.jpg`
//             );
//             const detection = await window.faceapi
//               .detectSingleFace(img)
//               .withFaceLandmarks()
//               .withFaceDescriptor();

//             if (!detection) {
//               console.warn(`No face in: ${label}/${i}.jpg`);
//               continue;
//             }

//             descriptions.push(detection.descriptor);
//           } catch (err) {
//             console.error(`Error with ${label}/${i}.jpg:`, err);
//           }
//         }

//         return new window.faceapi.LabeledFaceDescriptors(label, descriptions);
//       })
//     );
//   };

//   const startFaceDetection = async () => {
//     const labeledFaceDescriptors = await getLabeledFaceDescriptions();
//     const faceMatcher = new window.faceapi.FaceMatcher(labeledFaceDescriptors, 0.6);

//     const displaySize = {
//       width: videoRef.current.width,
//       height: videoRef.current.height,
//     };
//     window.faceapi.matchDimensions(canvasRef.current, displaySize);

//     setInterval(async () => {
//       const detections = await window.faceapi
//         .detectAllFaces(videoRef.current)
//         .withFaceLandmarks()
//         .withFaceDescriptors();

//       const resizedDetections = window.faceapi.resizeResults(
//         detections,
//         displaySize
//       );
//       const ctx = canvasRef.current.getContext("2d");
//       ctx.clearRect(0, 0, canvasRef.current.width, canvasRef.current.height);

//       const results = resizedDetections.map((d) =>
//         faceMatcher.findBestMatch(d.descriptor)
//       );

//       results.forEach((result, i) => {
//         const box = resizedDetections[i].detection.box;
//         const drawBox = new window.faceapi.draw.DrawBox(box, {
//           label: result.toString(),
//         });
//         drawBox.draw(canvasRef.current);
//       });
//     }, 500);
//   };

//   const captureImage = () => {
//     const tempCanvas = document.createElement("canvas");
//     tempCanvas.width = videoRef.current.width;
//     tempCanvas.height = videoRef.current.height;

//     const ctx = tempCanvas.getContext("2d");
//     ctx.drawImage(
//       videoRef.current,
//       0,
//       0,
//       tempCanvas.width,
//       tempCanvas.height
//     );

//     const dataUrl = tempCanvas.toDataURL("image/jpeg");

//     const img = document.getElementById("capturedImage");
//     img.src = dataUrl;

//     const link = document.createElement("a");
//     link.href = dataUrl;
//     link.download = "captured.jpg";
//     link.click();
//   };

//   return (
//     <div>
//       <div style={{ position: "relative" }}>
//         <h1>hi</h1>
//         <video
//           id="video"
//           ref={videoRef}
//           width="600"
//           height="450"
//           crossOrigin="anonymous"
//           alt="ESP32 stream"
//           style={{ position: "absolute", top: 0, left: 0 }}
//         />
//         <canvas
//           id="overlay"
//           ref={canvasRef}
//           width="600"
//           height="450"
//           style={{ position: "absolute", top: 0, left: 0 }}
//         />
//       </div>
//       <br />
//       <button onClick={captureImage} className="capture">Capture Image</button>
//       <br />
//       <img id="capturedImage" alt="Captured" />
//     </div>
//   );
// };

// export default FaceRecognition;
