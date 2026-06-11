const express = require('express');
const cors = require('cors');
const multer = require('multer');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const axios = require('axios');
const FormData = require('form-data');
require('dotenv').config();

const app = express();
app.use(cors());
app.use(express.json());

const ENCRYPTION_KEY = process.env.ENCRYPTION_KEY || crypto.randomBytes(32).toString('hex');
const PINATA_JWT = process.env.PINATA_JWT || 'your-pinata-jwt-here';
const PINATA_API = 'https://api.pinata.cloud/pinning/pinFileToIPFS';

const storage = multer({ dest: 'uploads/' });
const linkMap = new Map();

function encrypt(text) {
  const iv = crypto.randomBytes(16);
  const cipher = crypto.createCipher('aes-256-cbc', ENCRYPTION_KEY);
  let encrypted = cipher.update(text, 'utf8', 'hex');
  encrypted += cipher.final('hex');
  return iv.toString('hex') + ':' + encrypted;
}

function decrypt(text) {
  const parts = text.split(':');
  const iv = Buffer.from(parts.shift(), 'hex');
  const encrypted = parts.join(':');
  const decipher = crypto.createDecipher('aes-256-cbc', ENCRYPTION_KEY);
  let decrypted = decipher.update(encrypted, 'hex', 'utf8');
  decrypted += decipher.final('utf8');
  return decrypted;
}

async function uploadToPinata(filePath, fileName) {
  const formData = new FormData();
  formData.append('file', fs.createReadStream(filePath), { filename: fileName });

  const response = await axios.post(PINATA_API, formData, {
    maxContentLength: 'Infinity',
    headers: {
      'Content-Type': `multipart/form-data; boundary=${formData._boundary}`,
      Authorization: `Bearer ${PINATA_JWT}`
    }
  });

  return response.data;
}

// API Routes
app.post('/api/upload', storage.single('file'), async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ error: 'No file uploaded' });
    }

    const pinataResponse = await uploadToPinata(req.file.path, req.file.originalname);
    const ipfsHash = pinataResponse.IpfsHash;
    const ipfsUrl = `https://gateway.pinata.cloud/ipfs/${ipfsHash}`;

    fs.unlinkSync(req.file.path);

    const encryptedUrl = encrypt(ipfsUrl);
    const shortId = crypto.randomBytes(8).toString('hex');
    linkMap.set(shortId, encryptedUrl);

    res.json({
      success: true,
      shortId,
      encryptedUrl,
      ipfsHash,
      originalUrl: ipfsUrl
    });
  } catch (error) {
    console.error('Upload error:', error);
    res.status(500).json({ error: 'Upload failed', details: error.message });
  }
});

app.get('/api/file/:shortId', (req, res) => {
  try {
    const { shortId } = req.params;
    const encryptedUrl = linkMap.get(shortId);

    if (!encryptedUrl) {
      return res.status(404).json({ error: 'Link not found' });
    }

    const decryptedUrl = decrypt(encryptedUrl);
    res.json({
      success: true,
      url: decryptedUrl,
      encryptedUrl
    });
  } catch (error) {
    res.status(500).json({ error: 'Failed to decrypt link' });
  }
});

app.get('/api/files', (req, res) => {
  const files = Array.from(linkMap.entries()).map(([shortId, encryptedUrl]) => ({
    shortId,
    encryptedUrl
  }));
  res.json({ success: true, files });
});

app.get('/api/resolve/:shortId', async (req, res) => {
  try {
    const { shortId } = req.params;
    const encryptedUrl = linkMap.get(shortId);

    if (!encryptedUrl) {
      return res.status(404).json({ error: 'Link not found' });
    }

    const decryptedUrl = decrypt(encryptedUrl);
    const proxyResponse = await axios.get(decryptedUrl, { responseType: 'stream' });
    
    res.set('Content-Type', proxyResponse.headers['content-type']);
    proxyResponse.data.pipe(res);
  } catch (error) {
    console.error('Proxy error:', error);
    res.status(500).json({ error: 'Failed to proxy file' });
  }
});

// Serve frontend from root directory
const frontendBuildPath = path.join(__dirname, 'build');

app.use(express.static(frontendBuildPath));

// Catch-all for React router
app.get('*', (req, res) => {
  const indexPath = path.join(frontendBuildPath, 'index.html');
  if (fs.existsSync(indexPath)) {
    res.sendFile(indexPath);
  } else {
    res.status(404).json({ 
      error: 'Frontend not found. Please build the React app first.',
      message: 'Run "npm run build" to create the build directory'
    });
  }
});

const PORT = process.env.PORT || 3001;
app.listen(PORT, () => {
  console.log(`Pinata File Service running on port ${PORT}`);
  console.log(`Encryption Key: ${ENCRYPTION_KEY}`);
  console.log(`Frontend path: ${frontendBuildPath}`);
});