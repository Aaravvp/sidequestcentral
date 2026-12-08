import admin from 'firebase-admin';

if (!admin.apps.length) {
    const serviceAccount = JSON.parse(process.env.FIREBASE_SERVICE_KEY);
    admin.initializeApp({
        credential: admin.credential.cert(serviceAccount)
    });
}

const db = admin.firestore();

export default async function handler(req, res) {
    if (req.method !== 'POST') {
        return res.status(405).json({ error: 'Method not allowed' });
    }

    try {
        const authHeader = req.headers.authorization || '';
        const idToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : '';
        if (!idToken) {
            return res.status(401).json({ error: 'Missing authorization token.' });
        }

        const decoded = await admin.auth().verifyIdToken(idToken);
        const email = String(decoded.uid || '').trim().toLowerCase();
        if (!email) {
            return res.status(401).json({ error: 'Invalid user token.' });
        }

        const body = req.body || {};
        const newHandle = String(body.handle || '').trim().toLowerCase().replace(/^@/, '');
        const name = String(body.name || '').trim();
        const campus = String(body.campus || '').trim();
        const year = String(body.year || '').trim();

        if (!/^[a-z0-9_]{3,15}$/.test(newHandle)) {
            return res.status(400).json({ error: 'Username must be 3-15 chars (letters, numbers, underscores).' });
        }
        if (name.length < 2) {
            return res.status(400).json({ error: 'Name must be at least 2 characters.' });
        }

        const legacyCheck = await db.collection('users').where('handle', '==', newHandle).limit(1).get();
        if (!legacyCheck.empty && legacyCheck.docs[0].id !== email) {
            return res.status(409).json({ error: 'That username is already taken.' });
        }

        await db.runTransaction(async (tx) => {
            const userRef = db.collection('users').doc(email);
            const newHandleRef = db.collection('handles').doc(newHandle);

            const [userSnap, newHandleSnap] = await Promise.all([
                tx.get(userRef),
                tx.get(newHandleRef)
            ]);

            if (newHandleSnap.exists && newHandleSnap.data().email !== email) {
                throw new Error('HANDLE_TAKEN');
            }

            const oldHandle = userSnap.exists ? String(userSnap.data().handle || '').toLowerCase() : '';
            if (oldHandle && oldHandle !== newHandle) {
                const oldHandleRef = db.collection('handles').doc(oldHandle);
                const oldHandleSnap = await tx.get(oldHandleRef);
                if (oldHandleSnap.exists && oldHandleSnap.data().email === email) {
                    tx.delete(oldHandleRef);
                }
            }

            tx.set(newHandleRef, {
                email,
                updatedAt: admin.firestore.FieldValue.serverTimestamp()
            });

            const userUpdate = {
                name,
                handle: newHandle,
                campus,
                year,
                updatedAt: admin.firestore.FieldValue.serverTimestamp()
            };

            if (typeof body.pfpData === 'string') {
                userUpdate.pfpData = body.pfpData;
            }
            if (typeof body.sparksActive === 'boolean') {
                userUpdate.sparksActive = body.sparksActive;
            }

            tx.set(userRef, userUpdate, { merge: true });

            if (body.sparksProfile && typeof body.sparksProfile === 'object') {
                const sp = body.sparksProfile;
                const sparksRef = db.collection('dating_profiles').doc(email);
                tx.set(sparksRef, {
                    email,
                    name,
                    handle: newHandle,
                    campus,
                    year: sp.sparksYear || year,
                    pfpData: typeof body.pfpData === 'string' ? body.pfpData : (sp.pfpData || ''),
                    photos: Array.isArray(sp.photos) ? sp.photos.slice(0, 5) : [],
                    gender: sp.gender || 'guy',
                    interestedIn: sp.interestedIn || 'all',
                    sparksYear: sp.sparksYear || '',
                    languages: Array.isArray(sp.languages) ? sp.languages : [],
                    lookingFor: sp.lookingFor || 'friends / sidequests',
                    zodiac: sp.zodiac || '',
                    prompt: String(sp.bio || '').trim(),
                    active: body.sparksActive !== false,
                    updatedAt: admin.firestore.FieldValue.serverTimestamp()
                }, { merge: true });
            }
        });

        return res.status(200).json({ success: true, handle: newHandle });
    } catch (error) {
        if (error.message === 'HANDLE_TAKEN') {
            return res.status(409).json({ error: 'That username is already taken.' });
        }
        console.error('UPDATE PROFILE ERROR:', error);
        return res.status(500).json({ error: error.message || 'Failed to update profile' });
    }
}
