import { spawn } from "node:child_process";

export function openVideoRecorder(
  outputPath,
  { fps = 60, crop = [8, 8, 240, 224] } = {},
) {
  const vf = crop
    ? [
        "-vf",
        `crop=${crop[2]}:${crop[3]}:${crop[0]}:${crop[1]},scale=${crop[2] * 3}:${crop[3] * 3}:flags=neighbor`,
      ]
    : ["-vf", "scale=768:720:flags=neighbor"];
  const proc = spawn(
    "ffmpeg",
    [
      "-y",
      "-loglevel",
      "error",
      "-f",
      "image2pipe",
      "-vcodec",
      "mjpeg",
      "-framerate",
      String(fps),
      "-i",
      "-",
      ...vf,
      "-c:v",
      "libx264",
      "-preset",
      "fast",
      "-crf",
      "20",
      "-g",
      "60",
      "-keyint_min",
      "60",
      "-sc_threshold",
      "0",
      "-pix_fmt",
      "yuv420p",
      "-movflags",
      "+faststart",
      outputPath,
    ],
    { stdio: ["pipe", "ignore", "pipe"] },
  );
  let stderr = "";
  proc.stderr.on("data", (d) => (stderr += d.toString()));
  const done = new Promise((resolve, reject) => {
    proc.on("error", reject);
    proc.on("close", (code) =>
      code === 0
        ? resolve(undefined)
        : reject(Error("ffmpeg failed (" + code + "): " + stderr.trim())),
    );
  });
  let frames = 0;
  return {
    fps,
    writeBase64(b64) {
      frames++;
      const buf = Buffer.from(b64, "base64");
      if (!proc.stdin.write(buf)) {
        return new Promise((r) => proc.stdin.once("drain", r));
      }
    },
    async close() {
      proc.stdin.end();
      await done;
      return frames;
    },
  };
}
