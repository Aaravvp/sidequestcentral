import crypto from 'crypto';
import admin from 'firebase-admin';

if (!admin.apps.length) {
    const serviceAccount = JSON.parse(process.env.FIREBASE_SERVICE_KEY);
    admin.initializeApp({
        credential: admin.credential.cert(serviceAccount)
    });
}

const db = admin.firestore();

function createSignature(email, otp, expiresAt, purpose) {
    const secret = process.env.OTP_SECRET;
    if (!secret) throw new Error('OTP_SECRET is not configured');

    const payload = `${email}|${otp}|${expiresAt}|${purpose}`;
    return crypto
        .createHmac('sha256', secret)
        .update(payload)
        .digest('hex');
}

export default async function handler(req, res) {
    if (req.method !== 'POST') {
        return res.status(405).json({ error: 'Method not allowed' });
    }

    const { email, code, token, purpose = 'registration', handle = '' } = req.body || {};

    const cleanEmail = String(email || '').trim().toLowerCase();
    const cleanCode = String(code || '').trim();
    const cleanPurpose = String(purpose || 'registration').trim();
    const cleanHandle = String(handle || '').trim().toLowerCase().replace(/^@/, '');

    if (!cleanEmail || !cleanCode || !token) {
        return res.status(400).json({ error: 'Email, OTP code and verification token are required' });
    }

    try {
        const parts = String(token).split('.');
        if (parts.length !== 2) {
            return res.status(400).json({ error: 'Invalid verification token' });
        }

        const expiresAt = Number(parts[0]);
        const providedSignature = parts[1];

        if (!Number.isFinite(expiresAt) || !providedSignature) {
            return res.status(400).json({ error: 'Invalid verification token' });
        }

        if (Date.now() > expiresAt) {
            return res.status(400).json({ error: 'OTP has expired' });
        }

        const expectedSignature = createSignature(cleanEmail, cleanCode, expiresAt, cleanPurpose);

        const providedBuffer = Buffer.from(providedSignature, 'hex');
        const expectedBuffer = Buffer.from(expectedSignature, 'hex');

        if (
            providedBuffer.length !== expectedBuffer.length ||
            !crypto.timingSafeEqual(providedBuffer, expectedBuffer)
        ) {
            return res.status(400).json({ error: 'Invalid OTP code' });
        }

        if (cleanPurpose === 'registration') {
            if (!/^[a-z0-9_]{3,15}$/.test(cleanHandle)) {
                return res.status(400).json({ error: 'Handle must be 3-15 characters (letters, numbers, underscores).' });
            }

            const existingHandleQuery = await db.collection('users').where('handle', '==', cleanHandle).limit(1).get();
            if (!existingHandleQuery.empty && existingHandleQuery.docs[0].id !== cleanEmail) {
                return res.status(409).json({ error: 'This username is already taken.' });
            }

            await db.runTransaction(async (tx) => {
                const userRef = db.collection('users').doc(cleanEmail);
                const handleRef = db.collection('handles').doc(cleanHandle);

                const [userSnap, handleSnap] = await Promise.all([
                    tx.get(userRef),
                    tx.get(handleRef)
                ]);

                if (userSnap.exists) {
                    throw new Error('EMAIL_EXISTS');
                }
                if (handleSnap.exists && handleSnap.data().email !== cleanEmail) {
                    throw new Error('HANDLE_TAKEN');
                }

                tx.set(handleRef, {
                    email: cleanEmail,
                    updatedAt: admin.firestore.FieldValue.serverTimestamp()
                });
            });
        }

        const customToken = await admin.auth().createCustomToken(cleanEmail, {
            christVerified: true
        });

        return res.status(200).json({
            success: true,
            customToken,
            message: 'OTP verified successfully!'
        });

    } catch (error) {
        if (error.message === 'EMAIL_EXISTS') {
            return res.status(409).json({ error: 'This email is already registered. Please log in instead.' });
        }
        if (error.message === 'HANDLE_TAKEN') {
            return res.status(409).json({ error: 'This username is already taken. Please pick another.' });
        }
        console.error('VERIFY OTP ERROR:', error);
        return res.status(500).json({ error: error.message || 'Failed to verify OTP' });
    }
}
