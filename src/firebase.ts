import { initializeApp } from 'firebase/app';
import { getAuth } from 'firebase/auth';

// Firebase's browser SDK configuration identifies the public web app.
// Access to data is authorized separately by Firebase Auth, IAM, and the Worker.
// Never put a service-account key or any server secret in this file.
const firebaseConfig = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY || "AIzaSyDubgpkp5dZn_yDcry4a5uRR1ZEsT4SAe8",
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN || "dart-01-8cea6.firebaseapp.com",
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID || "dart-01-8cea6",
  storageBucket: import.meta.env.VITE_FIREBASE_STORAGE_BUCKET || "dart-01-8cea6.firebasestorage.app",
  messagingSenderId: import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID || "1003387068193",
  appId: import.meta.env.VITE_FIREBASE_APP_ID || "1:1003387068193:web:2ccbd6463c6832bb1ba860",
};

if (firebaseConfig.projectId !== 'dart-01-8cea6') {
  throw new Error('Firebase authentication project must match the Worker project.');
}

export const auth = getAuth(initializeApp(firebaseConfig));

// Use Japanese for Firebase verification, password reset, and email-change actions.
auth.languageCode = "ja";
