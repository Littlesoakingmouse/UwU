// Canvas and context setup
const canvas = document.getElementById('tree-canvas');
const videoElement = document.getElementById('webcam');
const canvasElement = document.getElementById('output-canvas');
const canvasCtx = canvasElement.getContext('2d');
const startBtn = document.getElementById('start-btn');
const resetBtn = document.getElementById('reset-btn');
const imgUpload = document.getElementById('img-upload');
const colorPicker = document.getElementById('color-picker');
const statusDiv = document.getElementById('status');
const surpriseImg = document.getElementById('surprise-img');

// WebGL setup for GPU acceleration
const gl = canvas.getContext('webgl') || canvas.getContext('experimental-webgl');
if (!gl) {
    alert('WebGL not supported! Your browser may be outdated.');
}

// Configuration
const config = {
    starCount: 450,
    treeHeight: 550,
    treeWidth: 380,
    splitDistance: 800,
    reformSpeed: 0.1,    // Slower for smoothness
    splitSpeed: 0.2,     // Slower for smoothness
    rotationSpeed: 0.002,
    frameSkip: 2         // Process more frames for smoother tracking
};

let frameCount = 0;

// Vertex shader - runs on GPU for each vertex
const vertexShaderSource = `
    attribute vec2 a_position;
    attribute float a_size;
    attribute float a_depth;
    attribute vec3 a_color;
    attribute float a_sparkle;
    
    uniform vec2 u_resolution;
    uniform vec2 u_center;
    uniform float u_rotation;
    
    varying vec3 v_color;
    varying float v_sparkle;
    varying float v_depth;
    
    void main() {
        // 3D rotation
        float cosR = cos(u_rotation);
        float sinR = sin(u_rotation);
        
        float x3d = a_position.x * cosR - a_depth * sinR;
        float z3d = a_position.x * sinR + a_depth * cosR;
        
        // Perspective projection
        float scale = 300.0 / (300.0 + z3d);
        vec2 pos2d = vec2(x3d, a_position.y) * scale + u_center;
        
        // Convert to clip space
        vec2 clipSpace = (pos2d / u_resolution) * 2.0 - 1.0;
        clipSpace.y = -clipSpace.y;
        
        gl_Position = vec4(clipSpace, 0.0, 1.0);
        gl_PointSize = a_size * scale * 2.5;
        
        v_color = a_color;
        v_sparkle = a_sparkle;
        v_depth = (z3d + 150.0) / 300.0;
    }
`;

// Fragment shader - runs on GPU for each pixel
const fragmentShaderSource = `
    precision mediump float;
    
    varying vec3 v_color;
    varying float v_sparkle;
    varying float v_depth;
    
    void main() {
        // Create circular star
        vec2 coord = gl_PointCoord - vec2(0.5);
        float dist = length(coord);
        
        if (dist > 0.5) {
            discard;
        }
        
        // Glow effect
        float glow = 1.0 - smoothstep(0.0, 0.5, dist);
        glow = pow(glow, 2.0);
        
        // Sparkle effect
        float sparkleIntensity = abs(sin(v_sparkle));
        float brightness = 0.6 + sparkleIntensity * 0.4;
        
        // Depth-based opacity
        float opacity = max(0.3, min(1.0, v_depth));
        
        // Final color with glow
        vec3 finalColor = v_color * brightness;
        float alpha = glow * opacity;
        
        gl_FragColor = vec4(finalColor, alpha);
    }
`;

// Compile shader
function compileShader(gl, source, type) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);

    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
        console.error('Shader compile error:', gl.getShaderInfoLog(shader));
        gl.deleteShader(shader);
        return null;
    }

    return shader;
}

// Create shader program
function createProgram(gl, vertexSource, fragmentSource) {
    const vertexShader = compileShader(gl, vertexSource, gl.VERTEX_SHADER);
    const fragmentShader = compileShader(gl, fragmentSource, gl.FRAGMENT_SHADER);

    const program = gl.createProgram();
    gl.attachShader(program, vertexShader);
    gl.attachShader(program, fragmentShader);
    gl.linkProgram(program);

    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
        console.error('Program link error:', gl.getProgramInfoLog(program));
        return null;
    }

    return program;
}

// Initialize WebGL program
const program = createProgram(gl, vertexShaderSource, fragmentShaderSource);
gl.useProgram(program);

// Get attribute and uniform locations
const positionLocation = gl.getAttribLocation(program, 'a_position');
const sizeLocation = gl.getAttribLocation(program, 'a_size');
const depthLocation = gl.getAttribLocation(program, 'a_depth');
const colorLocation = gl.getAttribLocation(program, 'a_color');
const sparkleLocation = gl.getAttribLocation(program, 'a_sparkle');

const resolutionLocation = gl.getUniformLocation(program, 'u_resolution');
const centerLocation = gl.getUniformLocation(program, 'u_center');
const rotationLocation = gl.getUniformLocation(program, 'u_rotation');

// Star data arrays for GPU
let positions = [];
let originalPositions = [];
let depths = [];
let originalDepths = [];
let sizes = [];
let colors = [];
let sparkles = [];
let sparklesSpeeds = [];
let velocities = [];
let targetPositions = [];
let targetDepths = [];

let rotation = 0;
let handDetected = false;
let splitAmount = 0; // 0 to 1, controls how split the tree is
let targetSplitAmount = 0; // Target split amount before smoothing
let camera = null;
let hands = null;

function createTreeStars() {
    positions = [];
    originalPositions = [];
    depths = [];
    originalDepths = [];
    sizes = [];
    colors = [];
    sparkles = [];
    sparklesSpeeds = [];
    velocities = [];
    targetPositions = [];
    targetDepths = [];

    // Create tree shape
    for (let i = 0; i < config.starCount; i++) {
        const progress = i / config.starCount;

        // Cone shape for tree (flipped to point upward)
        const y = config.treeHeight / 2 - progress * config.treeHeight;
        const maxRadius = (progress * 0.8 + 0.2) * config.treeWidth / 2;

        const angle = Math.random() * Math.PI * 2;
        const radius = Math.random() * maxRadius;

        const x = Math.cos(angle) * radius;
        const z = Math.sin(angle) * radius;

        // Position (x, y)
        positions.push(x, y);
        originalPositions.push(x, y);

        // Depth (z)
        depths.push(z);
        originalDepths.push(z);

        // Target positions (for splitting)
        targetPositions.push(x, y);
        targetDepths.push(z);

        // Velocity
        velocities.push(0, 0, 0);

        // Size
        sizes.push(8 + Math.random() * 12); // EVEN BIGGER (was 4 + rand*6)

        // Color (RGB)
        // Use selected color from picker or random golden hues if standard
        let r, g, b;

        if (config.customColor) {
            // Use custom color with slight variation
            const hex = config.customColor;
            const bigint = parseInt(hex.substring(1), 16);
            const cr = (bigint >> 16) & 255;
            const cg = (bigint >> 8) & 255;
            const cb = bigint & 255;

            // Add variation
            const variation = 0.8 + Math.random() * 0.4;
            r = (cr / 255) * variation;
            g = (cg / 255) * variation;
            b = (cb / 255) * variation;
        } else {
            // Default Golden/Colorful behavior
            const hue = Math.random() * 60 + 340;
            const h = hue / 360;
            const s = 1.0;
            const l = 0.6;

            // HSL to RGB conversion
            const c = (1 - Math.abs(2 * l - 1)) * s;
            const x2 = c * (1 - Math.abs((h * 6) % 2 - 1));
            const m = l - c / 2;

            if (h < 1 / 6) { r = c; g = x2; b = 0; }
            else if (h < 2 / 6) { r = x2; g = c; b = 0; }
            else if (h < 3 / 6) { r = 0; g = c; b = x2; }
            else if (h < 4 / 6) { r = 0; g = x2; b = c; }
            else if (h < 5 / 6) { r = x2; g = 0; b = c; }
            else { r = c; g = 0; b = x2; }

            r += m; g += m; b += m;
        }

        colors.push(r, g, b);

        // Sparkle
        sparkles.push(Math.random() * Math.PI * 2);
        sparklesSpeeds.push(0.02 + Math.random() * 0.05);
    }

    // Add star on top
    positions.push(0, config.treeHeight / 2 + 30);
    originalPositions.push(0, config.treeHeight / 2 + 30);
    depths.push(0);
    originalDepths.push(0);
    targetPositions.push(0, config.treeHeight / 2 + 30);
    targetDepths.push(0);
    velocities.push(0, 0, 0);
    sizes.push(50); // Massive top star (was 25)
    colors.push(1.0, 0.84, 0);
    sparkles.push(0);
    sparklesSpeeds.push(0.03);

    uploadToGPU();
}

function uploadToGPU() {
    // Create and bind buffers
    const positionBuffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, positionBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(positions), gl.DYNAMIC_DRAW);
    gl.enableVertexAttribArray(positionLocation);
    gl.vertexAttribPointer(positionLocation, 2, gl.FLOAT, false, 0, 0);

    const sizeBuffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, sizeBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(sizes), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(sizeLocation);
    gl.vertexAttribPointer(sizeLocation, 1, gl.FLOAT, false, 0, 0);

    const depthBuffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, depthBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(depths), gl.DYNAMIC_DRAW);
    gl.enableVertexAttribArray(depthLocation);
    gl.vertexAttribPointer(depthLocation, 1, gl.FLOAT, false, 0, 0);

    const colorBuffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, colorBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(colors), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(colorLocation);
    gl.vertexAttribPointer(colorLocation, 3, gl.FLOAT, false, 0, 0);

    const sparkleBuffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, sparkleBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(sparkles), gl.DYNAMIC_DRAW);
    gl.enableVertexAttribArray(sparkleLocation);
    gl.vertexAttribPointer(sparkleLocation, 1, gl.FLOAT, false, 0, 0);
}

function updateStars() {
    // Smoothly interpolate split amount with damping for stability
    const dampingFactor = 0.05; // Very smooth damping
    splitAmount += (targetSplitAmount - splitAmount) * dampingFactor;

    for (let i = 0; i < positions.length / 2; i++) {
        const idx = i * 2;
        const idx3 = i * 3;

        // Update sparkle
        sparkles[i] += sparklesSpeeds[i];

        // Interpolate between original and target based on splitAmount
        const targetX = originalPositions[idx] + (targetPositions[idx] - originalPositions[idx]) * splitAmount;
        const targetY = originalPositions[idx + 1] + (targetPositions[idx + 1] - originalPositions[idx + 1]) * splitAmount;
        const targetZ = originalDepths[i] + (targetDepths[i] - originalDepths[i]) * splitAmount;

        if (handDetected && splitAmount < 1) {
            // Split more
            const dx = targetX - positions[idx];
            const dy = targetY - positions[idx + 1];
            const dz = targetZ - depths[i];

            velocities[idx3] += dx * config.splitSpeed;
            velocities[idx3 + 1] += dy * config.splitSpeed;
            velocities[idx3 + 2] += dz * config.splitSpeed;

            velocities[idx3] *= 0.95;
            velocities[idx3 + 1] *= 0.95;
            velocities[idx3 + 2] *= 0.95;

            positions[idx] += velocities[idx3];
            positions[idx + 1] += velocities[idx3 + 1];
            depths[i] += velocities[idx3 + 2];
        } else if (!handDetected && splitAmount > 0) {
            // Reform
            const dx = originalPositions[idx] - positions[idx];
            const dy = originalPositions[idx + 1] - positions[idx + 1];
            const dz = originalDepths[i] - depths[i];

            positions[idx] += dx * config.reformSpeed;
            positions[idx + 1] += dy * config.reformSpeed;
            depths[i] += dz * config.reformSpeed;
        }
    }
}

function explodeStars() {
    for (let i = 0; i < positions.length / 2; i++) {
        const idx = i * 2;

        const angle = Math.random() * Math.PI * 2;
        const elevation = (Math.random() - 0.5) * Math.PI;
        const distance = config.splitDistance;

        targetPositions[idx] = originalPositions[idx] + Math.cos(angle) * Math.cos(elevation) * distance;
        targetPositions[idx + 1] = originalPositions[idx + 1] + Math.sin(elevation) * distance;
        targetDepths[i] = originalDepths[i] + Math.sin(angle) * Math.cos(elevation) * distance;
    }
}

function resizeCanvas() {
    const container = canvas.parentElement;
    canvas.width = container.clientWidth;
    canvas.height = container.clientHeight;
    gl.viewport(0, 0, canvas.width, canvas.height);
}

function render() {
    // Update star positions on CPU
    updateStars();

    // Upload updated positions to GPU
    const positionBuffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, positionBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(positions), gl.DYNAMIC_DRAW);
    gl.enableVertexAttribArray(positionLocation);
    gl.vertexAttribPointer(positionLocation, 2, gl.FLOAT, false, 0, 0);

    const depthBuffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, depthBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(depths), gl.DYNAMIC_DRAW);
    gl.enableVertexAttribArray(depthLocation);
    gl.vertexAttribPointer(depthLocation, 1, gl.FLOAT, false, 0, 0);

    const sparkleBuffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, sparkleBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(sparkles), gl.DYNAMIC_DRAW);
    gl.enableVertexAttribArray(sparkleLocation);
    gl.vertexAttribPointer(sparkleLocation, 1, gl.FLOAT, false, 0, 0);

    // Clear screen with transparent background (so CSS background shows)
    gl.clearColor(0.0, 0.0, 0.0, 0.0);
    gl.clear(gl.COLOR_BUFFER_BIT);

    // Enable blending for transparency
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE);

    // Update uniforms
    gl.uniform2f(resolutionLocation, canvas.width, canvas.height);
    gl.uniform2f(centerLocation, canvas.width / 2, canvas.height / 2 + 50);
    rotation += config.rotationSpeed;
    gl.uniform1f(rotationLocation, rotation);

    // Draw all stars in one GPU call!
    gl.drawArrays(gl.POINTS, 0, positions.length / 2);

    // Update surprise image opacity
    // Show when splitAmount is high (> 80%)
    if (surpriseImg) {
        // Map 0.8-1.0 to 0.0-1.0 opacity
        const revealThreshold = 0.8;
        let imgOpacity = 0;

        if (splitAmount > revealThreshold) {
            imgOpacity = (splitAmount - revealThreshold) / (1.0 - revealThreshold);
        }

        surpriseImg.style.opacity = imgOpacity;
    }

    requestAnimationFrame(render);
}

// MediaPipe Hands setup
function onResults(results) {
    // Detect hand and calculate distance based on hand scale
    if (results.multiHandLandmarks && results.multiHandLandmarks.length > 0) {
        const landmarks = results.multiHandLandmarks[0];

        // Calculate hand scale as proxy for distance
        // Use distance between wrist (0) and middle finger MCP (9)
        const wrist = landmarks[0];
        const middleMCP = landmarks[9];

        const dx = wrist.x - middleMCP.x;
        const dy = wrist.y - middleMCP.y;
        const dz = wrist.z - middleMCP.z; // Note: z is relative
        const handSize = Math.sqrt(dx * dx + dy * dy + dz * dz);

        // Map hand size to split amount
        // Closer hand = larger size -> more split
        // Further hand = smaller size -> less split
        // Typical range for hand size in frame: 0.1 (far) to 0.4 (close)
        const minSize = 0.12;
        const maxSize = 0.35;

        targetSplitAmount = Math.max(0, Math.min(1, (handSize - minSize) / (maxSize - minSize)));

        if (!handDetected) {
            handDetected = true;
            explodeStars();
        }

        // Update status based on distance
        const intensityPercent = Math.round(targetSplitAmount * 100);
        statusDiv.textContent = `✋ Proximity: ${intensityPercent}% - Move closer to explode!`;
        statusDiv.style.color = `hsl(${45 + targetSplitAmount * 15}, 100%, ${50 + targetSplitAmount * 20}%)`;
    } else {
        if (handDetected) {
            handDetected = false;
            targetSplitAmount = 0;
            statusDiv.textContent = '🎄 No hand detected - Tree reforming...';
            statusDiv.style.color = '#00ff88';
        }
    }
}

async function startCamera() {
    try {
        const stream = await navigator.mediaDevices.getUserMedia({
            video: { width: 640, height: 480 }
        });

        videoElement.srcObject = stream;

        hands = new Hands({
            locateFile: (file) => {
                return `https://cdn.jsdelivr.net/npm/@mediapipe/hands/${file}`;
            }
        });

        hands.setOptions({
            maxNumHands: 1,
            modelComplexity: 0,
            minDetectionConfidence: 0.5,
            minTrackingConfidence: 0.5
        });

        hands.onResults(onResults);

        let frameCount = 0; // Initialize frame counter
        camera = new Camera(videoElement, {
            onFrame: async () => {
                frameCount++;
                // Only process every Nth frame to reduce load
                if (frameCount % config.frameSkip === 0) {
                    try {
                        await hands.send({ image: videoElement });
                    } catch (error) {
                        console.error('Hand tracking error:', error);
                    }
                }
            },
            width: 640,
            height: 480
        });

        camera.start();

        statusDiv.textContent = '📹 Camera active - Move hand closer to split the tree!';
        statusDiv.style.color = '#00ff88';
        startBtn.textContent = 'Stop Hand Tracking';
        startBtn.style.background = 'linear-gradient(135deg, #d32f2f 0%, #ff6659 100%)';
    } catch (error) {
        console.error('Error accessing camera:', error);
        statusDiv.textContent = '❌ Camera access denied. Please allow camera permissions.';
        statusDiv.style.color = '#d32f2f';
    }
}

function stopCamera() {
    if (camera) {
        camera.stop();
        camera = null;
    }

    if (videoElement.srcObject) {
        const tracks = videoElement.srcObject.getTracks();
        tracks.forEach(track => track.stop());
        videoElement.srcObject = null;
    }

    statusDiv.textContent = 'Ready to start';
    statusDiv.style.color = '#00ff88';
    startBtn.textContent = 'Start Hand Tracking';
    startBtn.style.background = 'linear-gradient(135deg, #ffd700 0%, #ffed4e 100%)';
    handDetected = false;
}

// Event listeners
// Event listeners for Customization
imgUpload.addEventListener('change', (e) => {
    const file = e.target.files[0];
    if (file) {
        const reader = new FileReader();
        reader.onload = (e) => {
            surpriseImg.src = e.target.result;
            statusDiv.textContent = '📸 Image updated!';
            statusDiv.style.color = '#00ff88';
        };
        reader.readAsDataURL(file);
    }
});

colorPicker.addEventListener('input', (e) => {
    config.customColor = e.target.value;
    createTreeStars(); // Regenerate stars with new color
});

startBtn.addEventListener('click', () => {
    if (camera) {
        stopCamera();
    } else {
        startCamera();
    }
});

resetBtn.addEventListener('click', () => {
    createTreeStars();
    handDetected = false;
    statusDiv.textContent = '🎄 Tree reset!';
    statusDiv.style.color = '#00ff88';
});

window.addEventListener('resize', resizeCanvas);

// Initialize
resizeCanvas();
createTreeStars();
render();

canvasElement.width = 640;
canvasElement.height = 480;
