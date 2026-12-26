
import { spawn } from "child_process";
import fs from 'fs'
import path from 'path'
import jwt from 'jsonwebtoken'
// const fs = require("fs");
// const path = require("path");
// const dotenv = require('dotenv').config()
import express from "express";
import multer from "multer";
import { S3Client, PutObjectCommand, GetObjectCommand } from "@aws-sdk/client-s3";
import { MusicKit } from 'node-musickit-api'
import "dotenv/config"
import crypto from "crypto"
import { importPKCS8 } from 'jose'

const app = express();
const upload = multer({ storage: multer.memoryStorage() });

// const { Shazam } = require("node-shazam");

const CLIP_SECONDS = 5;
const INTERVAL_MS = 60 * 1000;
const SAMPLE_RATE = 41000; // 16 kHz mono is what Shazam fingerprinting uses
const OUTPUT_DIR = "recordings";
const LOG_FILE = "songs.jsonl";
const AUDIO_DEVICE = process.env.AUDIO_DEVICE || null;
const KEEP_CLIPS = process.env.KEEP_CLIPS !== "0";

fs.mkdirSync(OUTPUT_DIR, { recursive: true });
console.log('YESSS', typeof process.env.APPLE_P8)
const p8 = process.env.APPLE_P8.replace(/\\n/g, '\n')
//const privateKey = await importPKCS8(p8, 'ES256')
const privateKey = fs.readFileSync('./AuthKey_WW5F5Q5DK5.p8')
const keyId = process.env.APPLE_KEY_ID
const teamId = process.env.APPLE_TEAM_ID


function generateMusicKitToken () {
       const token = jwt.sign(
        {
            iss: teamId,
            iat: Math.floor(Date.now() / 1000),
            exp: Math.floor(Date.now() / 1000) + (15 * 60),
            aud: "appstoreconnect-v1"
        },
        privateKey,
        {
            algorithm: 'ES256',
            header: {
                alg: 'ES256',
                kid: keyId,
                typ: 'JWT'
            }
        }
    )

console.log('tokkkkk:', token) 

    return token
}

async function initMusicKit () {
    const devToken = generateMusicKitToken();
    
    const response = await fetch('https://api.music.apple.com/v1/me/library/playlists', {
        headers: {
            Authorization: `Bearer ${devToken}`
        }
    })
    
    if (!response.ok) {
        throw new Error(`Apple Music api error: ${response.status} ${response.statusText}`)
    }
    
    const data = await response.json()
    conole.log('success:', data)
}

//initMusicKit()


//const musicKit = new MusicKit({
    //key: {
        //id: k,
        //teamId: process.env.APPLE_TEAM_ID,
        //p8: p8
    //}
//})

// const shazam = new Shazam();

let recording = false;
let currentProc = null;
let shuttingDown = false;

function timestamp() {
  return new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
}

function recordClip() {
  if (recording || shuttingDown) return;
  recording = true;

  const file = path.join(OUTPUT_DIR, `recording-${timestamp()}.mp3`);

  // "-d" = default input via CoreAudio. Or name a device explicitly.
  const input = AUDIO_DEVICE ? ["-t", "coreaudio", AUDIO_DEVICE] : ["-d"];

  const args = [
    ...input,
    "-r", String(SAMPLE_RATE),
    "-c", "2",
    "-b", "16",
    file,
    "trim", "0", String(CLIP_SECONDS),
  ];

  console.log(`[${new Date().toLocaleTimeString()}] Recording ${CLIP_SECONDS}s...`);

  currentProc = spawn("sox", args, { stdio: ["ignore", "ignore", "pipe"] });

  let stderr = "";
  currentProc.stderr.on("data", (d) => (stderr += d.toString()));

  currentProc.on("error", (err) => {
    recording = false;
    currentProc = null;
    if (err.code === "ENOENT") {
      console.error("SoX not found. Install it with: brew install sox");
      process.exit(1);
    }
    console.error("Failed to start recording:", err.message);
  });

  currentProc.on("close", (code) => {
    recording = false;
    currentProc = null;
    if (code !== 0) {
      if (!shuttingDown) {
        console.error(`SoX exited with code ${code}:\n${stderr}`);
        console.error(
          "If this is a permissions error, allow your terminal under " +
            "System Settings > Privacy & Security > Microphone."
        );
      }
      return;
    }
    // Recognize in the background so the next recording is never delayed.
    identify(file);
  });
}

async function uploadToS3(file) {

    const accessKeyId = process.env.AWS_ACCESS_KEY_2 || '';
    const secretAccessKey = process.env.AWS_SECRET_ACCESS_KEY || '';
    const bucketName = process.env.AWS_S3_BUCKET_NAME || ''
    const bucketRegion = process.env.AWS_REGION || '';
    
    const s3 = new S3Client({
            region: bucketRegion,
            credentials: {
            accessKeyId: accessKeyId,
            secretAccessKey: secretAccessKey
        }
    })

    try {
        const key = `recording-${Date.now()}.mp3`;
        const fileBuffer = fs.readFileSync(file)
    
        const sendFile = await s3.send(
            new PutObjectCommand({
                Bucket: bucketName,
                Key: file,
                Body: fileBuffer,
                ContentType: 'audio/mpeg',
            })
        );


        console.log(key)
        const clipUrl = `https://${bucketName}.s3.${bucketRegion}.amazonaws.com/${file}`
        return clipUrl
    } catch (err) {
        console.log('error: ', err)
    }
}

async function identify(file) {
  try {

    console.log('fff', file)
    const shazamKey = process.env.SHAZAM_API_KEY
    const shazamBaseUrl = process.env.SHAZAM_BASE_URL

    const fileUrl = await uploadToS3(file).then();
    console.log('urrrrr', fileUrl)
    const recognizeSong = await fetch(`${shazamBaseUrl}/api/v2/recognize`, {
        mode: 'no-cors',
        method: 'POST',
        headers: {
        "Content-Type": "application/json",
        'Authorization': 'Bearer ' + shazamKey
        },
        body: JSON.stringify({url: fileUrl})
    }).then()

    const results = await recognizeSong.json()

    console.log('results:', results)

    if (results.status === 'processing') {

        // checkProcessing(data.uuid, false)
            let found = false
            let searchInterval;
            let searchCount = 0;
            if (!found) {
                searchInterval = setInterval(async () => {
                    if (searchCount < 4) {
                        const research = await checkProcessing(results.uuid).then();
                        // console.log(research.json())
                        // console.log('researrrrch', research)
                        if (research.status === 'success') {
                            saveToPlaylist(research.results[0])
                            found = true;
                            clearInterval(searchInterval)
                        }
                    }
                    searchCount++
                }, 3000)
            } 
            
    } else if (results.status === 'success') {
        saveToPlaylist(results)
    } else if (results.status === 'failed') {
        console.log('failed, song not found')
    }

    // const result = await shazam.recognise(file, "en-US");
    // const track = result && result.track;

    // if (!track) {
    //   console.log(`  No match for ${path.basename(file)}`);
    // } else {
    //   const entry = {
    //     time: new Date().toISOString(),
    //     title: track.title,
    //     artist: track.subtitle,
    //     url: track.url,
    //     clip: path.basename(file),
    //   };
    //   console.log(`  Match: ${entry.artist} - ${entry.title}`);
    //   fs.appendFileSync(LOG_FILE, JSON.stringify(entry) + "\n");
    // }
  } catch (err) {
    console.error(`  Recognition failed for ${path.basename(file)}:`, err.message);
  } finally {
    if (!KEEP_CLIPS) {
      fs.unlink(file, () => {});
    }
  }
}

async function checkProcessing (uuid) {
    console.log('checking again', uuid)
    const shazamKey = process.env.SHAZAM_API_KEY
    const shazamBaseUrl = process.env.SHAZAM_BASE_URL

    const recognizeSong = await fetch(`${shazamBaseUrl}/api/v2/results/${uuid}`, {
        mode: 'no-cors',
        method: 'GET',
        headers: {
        "Content-Type": "application/json",
        'Authorization': 'Bearer ' + shazamKey
        }
    })

    const results = await recognizeSong.json()
    return results
    
}

async function saveToPlaylist (songData) {
    console.log('saving to lsit', songData)
    console.log("DATA ", JSON.stringify(songData))
    const id = songData.links.appleMusic?.split('song/')[1]
    //const song = await musicKit.songs.get('us', id)
    //console.log('datttta:', song.data)
}

async function setupMusicKitAuth () {
    //const jwt = await musicKit.auth()
    //console.log('jjjjj', jwt)
}

//fsetupMusicKitAuth();
recordClip();
const timer = setInterval(recordClip, INTERVAL_MS);

function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  clearInterval(timer);
  console.log("\nStopping...");
  if (currentProc) {
    currentProc.once("close", () => process.exit(0));
    currentProc.kill("SIGINT"); // lets SoX finalize the WAV header
  } else {
    process.exit(0);
  }
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
