// In-app camera. takePhotos() resolves to a list of image files, [] for "continue without photo", or null if cancelled.
const $ = (s) => document.querySelector(s);

export function takePhotos({ title, ok, skip = "", max = 12 }) {
  const dlg = $("#camDlg"), video = $("#camVideo"), msg = $("#camMsg");
  const shots = [];   // { file, url }
  let stream = null, facing = "environment", done = false;

  return new Promise((resolve) => {
    const stop = () => { stream?.getTracks().forEach((t) => t.stop()); stream = null; video.srcObject = null; };
    const finish = (result) => {
      if (done) return;
      done = true; stop(); shots.forEach((s) => URL.revokeObjectURL(s.url));
      dlg.onclose = null; dlg.close(); resolve(result);
    };
    const draw = () => {
      $("#camThumbs").replaceChildren(...shots.map((s, i) => {
        const b = Object.assign(document.createElement("button"), { type: "button", title: "Remove" });
        b.setAttribute("aria-label", `Remove photo ${i + 1}`);
        b.append(Object.assign(document.createElement("img"), { src: s.url, alt: `Photo ${i + 1}` }));
        b.onclick = () => { URL.revokeObjectURL(s.url); shots.splice(i, 1); draw(); };
        return b;
      }));
      $("#camOk").disabled = !shots.length;
      $("#camSkip").hidden = !skip || shots.length > 0;
      $("#camShot").disabled = !stream || (max > 1 && shots.length >= max);
    };
    const add = (file) => {
      if (max === 1) shots.splice(0).forEach((s) => URL.revokeObjectURL(s.url));
      if (shots.length < max) shots.push({ file, url: URL.createObjectURL(file) });
      draw();
    };
    const start = async () => {
      stop(); draw();
      video.hidden = false; msg.textContent = "Starting the camera…";
      try {
        const s = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: facing }, width: { ideal: 1920 }, height: { ideal: 1440 } }, audio: false });
        if (done) return s.getTracks().forEach((t) => t.stop());   // closed while the permission question was open
        stop(); stream = s; video.srcObject = s; msg.textContent = "";
      } catch {
        video.hidden = true;
        msg.textContent = "Camera not available. Allow camera access for this site, or use Upload files.";
      }
      draw();
    };

    $("#camTitle").textContent = title;
    $("#camOk").textContent = ok;
    $("#camSkip").textContent = skip;
    $("#camFiles").multiple = max > 1;
    $("#camShot").onclick = () => {
      if (!video.videoWidth) return;
      const c = Object.assign(document.createElement("canvas"), { width: video.videoWidth, height: video.videoHeight });
      c.getContext("2d").drawImage(video, 0, 0);
      c.toBlob((b) => b && !done && add(new File([b], `photo-${Date.now()}.jpg`, { type: "image/jpeg" })), "image/jpeg", 0.9);
    };
    $("#camFlip").onclick = () => { facing = facing === "environment" ? "user" : "environment"; start(); };
    $("#camFiles").onchange = (e) => { [...e.target.files].forEach(add); e.target.value = ""; };
    $("#camCancel").onclick = () => finish(null);
    $("#camSkip").onclick = () => finish([]);
    $("#camOk").onclick = () => finish(shots.map((s) => s.file));
    dlg.onclose = () => finish(null);   // Escape key
    dlg.showModal();
    start();
  });
}
