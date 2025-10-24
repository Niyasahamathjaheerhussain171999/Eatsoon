// =================================================================
//  STEP 1: IMPORT THE TOOLS (v2 STYLE)
// =================================================================
const { onObjectFinalized } = require("firebase-functions/v2/storage");
const { getFirestore } = require("firebase-admin/firestore");
const { initializeApp } = require("firebase-admin/app");
const { ImageAnnotatorClient } = require("@google-cloud/vision");
const logger = require("firebase-functions/logger");

// Initialize Firebase
initializeApp();

// =================================================================
//  STEP 2: DEFINE THE CLOUD FUNCTION (v2 STYLE WITH REGION)
// =================================================================
exports.scanReceipt = onObjectFinalized(
    {
        region: "europe-west2", // <-- THE FIX IS HERE
        bucket: "eatsoon-mvp.appspot.com",
    },
    async (event) => {
        const fileBucket = event.data.bucket;
        const filePath = event.data.name;

        if (!filePath.startsWith("receipts/")) {
            logger.log("This is not a receipt. Ignoring.");
            return null;
        }

        const db = getFirestore();
        const scanDocRef = await db.collection("receipt_scans").add({
            status: "processing",
            createdAt: new Date(),
            fileName: filePath,
        });

        logger.log(`Created scan job with ID: ${scanDocRef.id}`);

        const visionClient = new ImageAnnotatorClient();
        const gcsPath = `gs://${fileBucket}/${filePath}`;
        
        logger.log(`Scanning text from image: ${gcsPath}`);

        const [result] = await visionClient.textDetection(gcsPath);
        const rawText = result.fullTextAnnotation ? result.fullTextAnnotation.text : "";
        
        logger.log("Successfully extracted text from receipt.");

        await scanDocRef.update({
            status: "completed",
            rawText: rawText,
        });

        logger.log("Function finished. Scan result saved to Firestore.");
        return null;
    }
);