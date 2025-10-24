const AWS = require('aws-sdk');
const axios = require('axios');

// Initialize AWS services
const textract = new AWS.Textract({ region: process.env.AWS_REGION || 'us-east-1' });
const s3 = new AWS.S3({ region: process.env.AWS_REGION || 'us-east-1' });

// Firebase configuration
const FIREBASE_WEBHOOK_URL = process.env.FIREBASE_WEBHOOK_URL;
const FIREBASE_PROJECT_ID = process.env.FIREBASE_PROJECT_ID;

/**
 * MVP AWS Lambda handler for OCR processing
 * Integrates with Firebase Cloud Functions for London launch
 */
exports.handler = async (event) => {
    console.log('Received event:', JSON.stringify(event, null, 2));
    
    try {
        // Parse the event from Firebase Storage trigger
        const { imageUrl, scanId } = event;
        
        console.log(`Processing receipt scan ${scanId}`);
        
        // Download image from Firebase Storage
        const imageBuffer = await downloadImageFromFirebase(imageUrl);
        
        // Process image with AWS Rekognition
        const extractedText = await extractTextFromImage(imageBuffer);
        
        // Send OCR result back to Firebase
        await sendOCRResultToFirebase(scanId, extractedText);
        
        console.log(`Successfully processed OCR for scan ${scanId}`);
        
        return {
            statusCode: 200,
            body: JSON.stringify({
                message: 'OCR processing completed',
                scanId: scanId,
                textLength: extractedText.length
            })
        };
        
    } catch (error) {
        console.error('Error processing OCR:', error);
        
        // Send error back to Firebase
        if (event.scanId) {
            await sendErrorToFirebase(event.scanId, error.message);
        }
        
        return {
            statusCode: 500,
            body: JSON.stringify({
                error: 'Failed to process OCR',
                message: error.message
            })
        };
    }
};

/**
 * Download image from Firebase Storage URL
 */
async function downloadImageFromFirebase(imageUrl) {
    try {
        console.log(`Downloading image from: ${imageUrl}`);
        const response = await axios.get(imageUrl, {
            responseType: 'arraybuffer',
            timeout: 30000
        });
        
        return Buffer.from(response.data);
    } catch (error) {
        console.error('Error downloading image:', error);
        throw new Error(`Failed to download image: ${error.message}`);
    }
}

/**
 * Extract text from image using AWS Textract
 */
async function extractTextFromImage(imageBuffer) {
    try {
        console.log('Extracting text using AWS Textract...');
        
        const params = {
            Document: {
                Bytes: imageBuffer
            }
        };
        
        const result = await textract.detectDocumentText(params).promise();
        
        // Extract text from the response
        const textLines = result.Blocks
            .filter(block => block.BlockType === 'LINE')
            .map(block => block.Text)
            .join('\n');
            
        console.log('Extracted text:', textLines);
        return textLines;
        
    } catch (error) {
        console.error('Error extracting text:', error);
        throw new Error(`Failed to extract text: ${error.message}`);
    }
}

/**
 * Parse receipt data and predict expiry dates
 */
async function parseReceiptData(extractedText) {
    try {
        console.log('Parsing receipt data...');
        
        // Extract food items from receipt text
        const foodItems = extractFoodItems(extractedText);
        
        // Predict expiry dates based on food type
        const itemsWithExpiry = foodItems.map(item => ({
            ...item,
            predictedExpiry: predictExpiryDate(item.name, item.category),
            confidence: calculateConfidence(item.name, extractedText)
        }));
        
        console.log(`Extracted ${itemsWithExpiry.length} food items`);
        return {
            items: itemsWithExpiry,
            expiryPredictions: itemsWithExpiry.map(item => ({
                itemName: item.name,
                predictedExpiry: item.predictedExpiry,
                status: getExpiryStatus(item.predictedExpiry),
                confidence: item.confidence
            })),
            confidence: calculateOverallConfidence(itemsWithExpiry)
        };
        
    } catch (error) {
        console.error('Error parsing receipt data:', error);
        throw new Error(`Failed to parse receipt data: ${error.message}`);
    }
}

/**
 * Extract food items from receipt text
 */
function extractFoodItems(text) {
    const foodKeywords = [
        'milk', 'bread', 'eggs', 'cheese', 'yogurt', 'butter', 'chicken', 'beef', 'fish',
        'apple', 'banana', 'orange', 'lettuce', 'tomato', 'onion', 'carrot', 'potato',
        'rice', 'pasta', 'cereal', 'juice', 'soda', 'water', 'coffee', 'tea',
        'organic', 'fresh', 'frozen', 'dairy', 'meat', 'produce', 'bakery'
    ];
    
    const lines = text.split('\n');
    const foodItems = [];
    
    lines.forEach(line => {
        const lowerLine = line.toLowerCase();
        const foundFoods = foodKeywords.filter(food => lowerLine.includes(food));
        
        if (foundFoods.length > 0) {
            foodItems.push({
                name: line.trim(),
                category: categorizeFood(foundFoods[0]),
                quantity: extractQuantity(line),
                price: extractPrice(line)
            });
        }
    });
    
    return foodItems;
}

/**
 * Categorize food items for better expiry prediction
 */
function categorizeFood(foodName) {
    const categories = {
        dairy: ['milk', 'cheese', 'yogurt', 'butter', 'cream'],
        meat: ['chicken', 'beef', 'fish', 'pork', 'lamb'],
        produce: ['apple', 'banana', 'orange', 'lettuce', 'tomato', 'onion', 'carrot', 'potato'],
        bakery: ['bread', 'cereal', 'bagel', 'muffin', 'croissant'],
        beverages: ['juice', 'soda', 'water', 'coffee', 'tea', 'wine', 'beer']
    };
    
    for (const [category, items] of Object.entries(categories)) {
        if (items.some(item => foodName.includes(item))) {
            return category;
        }
    }
    
    return 'other';
}

/**
 * Predict expiry date based on food category
 */
function predictExpiryDate(itemName, category) {
    const now = new Date();
    const expiryDays = {
        dairy: 7,
        meat: 3,
        produce: 5,
        bakery: 3,
        beverages: 30,
        other: 7
    };
    
    const daysToAdd = expiryDays[category] || 7;
    const expiryDate = new Date(now.getTime() + (daysToAdd * 24 * 60 * 60 * 1000));
    
    return expiryDate.toISOString().split('T')[0];
}

/**
 * Get expiry status (green, orange, red)
 */
function getExpiryStatus(expiryDate) {
    const today = new Date();
    const expiry = new Date(expiryDate);
    const daysUntilExpiry = Math.ceil((expiry - today) / (24 * 60 * 60 * 1000));
    
    if (daysUntilExpiry <= 1) return 'red';
    if (daysUntilExpiry <= 3) return 'orange';
    return 'green';
}

/**
 * Extract quantity from receipt line
 */
function extractQuantity(line) {
    const quantityMatch = line.match(/(\d+)\s*(kg|g|lb|oz|pcs|pieces?|pack|bottle|can)/i);
    return quantityMatch ? `${quantityMatch[1]} ${quantityMatch[2]}` : '1 unit';
}

/**
 * Extract price from receipt line
 */
function extractPrice(line) {
    const priceMatch = line.match(/\$?(\d+\.?\d*)/);
    return priceMatch ? `$${priceMatch[1]}` : 'N/A';
}

/**
 * Calculate confidence score for individual item
 */
function calculateConfidence(itemName, fullText) {
    const confidenceFactors = {
        hasPrice: /\$?\d+\.?\d*/.test(itemName) ? 0.2 : 0,
        hasQuantity: /\d+\s*(kg|g|lb|oz|pcs|pieces?)/i.test(itemName) ? 0.2 : 0,
        isCommonFood: /milk|bread|eggs|cheese|chicken|apple|banana/i.test(itemName) ? 0.3 : 0,
        textLength: Math.min(itemName.length / 20, 0.3)
    };
    
    return Math.min(Object.values(confidenceFactors).reduce((sum, val) => sum + val, 0), 1);
}

/**
 * Calculate overall confidence score
 */
function calculateOverallConfidence(items) {
    if (items.length === 0) return 0;
    
    const avgConfidence = items.reduce((sum, item) => sum + item.confidence, 0) / items.length;
    const itemCountBonus = Math.min(items.length / 10, 0.2);
    
    return Math.min(avgConfidence + itemCountBonus, 1);
}

/**
 * Send OCR result back to Firebase
 */
async function sendOCRResultToFirebase(scanId, extractedText) {
    try {
        console.log(`Sending OCR result to Firebase for scan ${scanId}`);
        
        const payload = {
            scanId: scanId,
            rawText: extractedText,
            confidence: 0.95
        };
        
        const response = await axios.post(FIREBASE_WEBHOOK_URL, payload, {
            headers: {
                'Content-Type': 'application/json'
            },
            timeout: 10000
        });
        
        console.log('Successfully sent OCR result to Firebase');
        
    } catch (error) {
        console.error('Error sending OCR result to Firebase:', error);
        throw new Error(`Failed to send OCR result to Firebase: ${error.message}`);
    }
}

/**
 * Send error back to Firebase
 */
async function sendErrorToFirebase(receiptId, errorMessage) {
    try {
        console.log(`Sending error to Firebase for receipt ${receiptId}`);
        
        const payload = {
            receiptId: receiptId,
            error: errorMessage
        };
        
        await axios.post(FIREBASE_WEBHOOK_URL, payload, {
            headers: {
                'Content-Type': 'application/json'
            },
            timeout: 10000
        });
        
        console.log('Successfully sent error to Firebase');
        
    } catch (error) {
        console.error('Error sending error to Firebase:', error);
    }
}
