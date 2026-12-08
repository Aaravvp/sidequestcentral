import crypto from 'crypto';
import admin from 'firebase-admin';

if (!admin.apps.length) {
  const serviceAccount = JSON.parse(process.env.FIREBASE_SERVICE_KEY);
  admin.initializeApp({
    credential: admin.credential.cert(serviceAccount)
  });
}

const db = admin.firestore();

function hashPassword(password) {
  return crypto.createHash('sha256').update(password).digest('hex');
}

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  try {
    const email = (req.body?.email || '').trim().toLowerCase();
    const password = req.body?.password || '';

    if (!email || !password) {
      return res.status(400).json({ error: 'Email and password are required.' });
    }

    const bannedDoc = await db.collection('bannedUsers').doc(email).get();
    if (bannedDoc.exists) {
      return res.status(403).json({ error: 'This account is banned by administrators.' });
    }

    const userDoc = await db.collection('users').doc(email).get();
    if (!userDoc.exists) {
      return res.status(404).json({ error: 'No account found for this email. Please register first.' });
    }

    const userData = userDoc.data();
    const inputHash = hashPassword(password);

    if (userData.passwordHash !== inputHash) {
      return res.status(401).json({ error: 'Incorrect password.' });
    }

    const customToken = await admin.auth().createCustomToken(email);

    return res.status(200).json({
      customToken,
      user: {
        name: userData.name || email.split('@')[0],
        handle: userData.handle || email.split('@')[0],
        campus: userData.campus || '',
        year: userData.year || ''
      }
    });
  } catch (err) {
    console.error('Login API error:', err);
    return res.status(500).json({ error: err.message || 'Internal server error' });
  }
}
