const express = require('express');
const path = require('path');

const app = express();
const PORT = 3001;

// Serve static files
app.use(express.static('public'));
app.use(express.json());

// Main test page
app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'pages', 'index.html'));
});

// Click test page
app.get('/click-tests', (req, res) => {
  res.sendFile(path.join(__dirname, 'pages', 'click-tests.html'));
});

// Success page (for navigation tests)
app.get('/success', (req, res) => {
  res.send(`
    <!DOCTYPE html>
    <html>
    <head>
      <title>Success Page</title>
    </head>
    <body>
      <h1 id="success-message">Navigation Successful!</h1>
      <p>You have successfully navigated to this page.</p>
    </body>
    </html>
  `);
});

// API endpoint for testing dynamic interactions
app.post('/api/click-recorded', (req, res) => {
  console.log('Click recorded:', req.body);
  res.json({ success: true, message: 'Click recorded' });
});

app.listen(PORT, '0.0.0.0', () => {
  console.log(`Test web server running on http://0.0.0.0:${PORT}`);
});
