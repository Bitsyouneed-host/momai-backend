import express, { Request, Response } from "express";
import { query, param } from "express-validator";
import { authenticate } from "../middleware/auth";
import { validate } from "../middleware/validation";
import * as placesService from "../services/places";

const router = express.Router();

router.use(authenticate);

// Search providers by text query (supports zipcode or lat/lng)
// If user has insurance, search will prioritize in-network providers
router.get(
  "/providers",
  [
    query("q").trim().notEmpty().withMessage("Search query is required"),
    query("lat").optional().isFloat({ min: -90, max: 90 }),
    query("lng").optional().isFloat({ min: -180, max: 180 }),
    query("zipcode").optional().isString(),
    query("radius").optional().isInt({ min: 1000, max: 50000 }),
    query("type")
      .optional()
      .isIn([
        "doctor",
        "dentist",
        "hospital",
        "pharmacy",
        "physiotherapist",
        "veterinary_care",
        "health",
        "insurance_agency",
        "insurance",
      ]),
    query("insurance").optional().isString(), // Insurance provider name for in-network search
    validate,
  ],
  async (req: Request, res: Response): Promise<void> => {
    try {
      const { q, lat, lng, zipcode, radius, type, insurance } = req.query;

      // Build search query - include zipcode and insurance if provided
      let searchQuery = q as string;

      // If user has insurance, modify search to find in-network providers
      if (insurance && typeof insurance === "string" && insurance.trim()) {
        // Add insurance acceptance to the search query
        // This helps Google Places return providers that mention accepting this insurance
        searchQuery = `${q} accepting ${insurance}`;
        console.log(
          `[Search] Searching for in-network providers: "${searchQuery}"`,
        );
      }

      if (zipcode) {
        searchQuery = `${searchQuery} near ${zipcode}`;
      }

      const options: placesService.SearchOptions = {
        query: searchQuery,
      };

      if (lat && lng) {
        options.location = {
          lat: parseFloat(lat as string),
          lng: parseFloat(lng as string),
        };
      }

      if (radius) {
        options.radius = parseInt(radius as string, 10);
      }

      if (type) {
        options.type = type as string;
      }

      const results = await placesService.searchPlaces(options);

      res.json({
        success: true,
        data: {
          providers: results,
          insuranceFiltered: !!insurance, // Let client know if insurance filter was applied
        },
      });
    } catch (error) {
      console.error("Provider search error:", error);
      res.status(500).json({
        success: false,
        message: "Error searching for providers",
      });
    }
  },
);

// Search nearby providers by type
router.get(
  "/nearby",
  [
    query("lat")
      .isFloat({ min: -90, max: 90 })
      .withMessage("Valid latitude is required"),
    query("lng")
      .isFloat({ min: -180, max: 180 })
      .withMessage("Valid longitude is required"),
    query("type")
      .isIn([
        "doctor",
        "dentist",
        "hospital",
        "pharmacy",
        "physiotherapist",
        "veterinary_care",
        "health",
      ])
      .withMessage("Valid provider type is required"),
    query("radius").optional().isInt({ min: 1000, max: 50000 }),
    validate,
  ],
  async (req: Request, res: Response): Promise<void> => {
    try {
      const { lat, lng, type, radius } = req.query;

      const location = {
        lat: parseFloat(lat as string),
        lng: parseFloat(lng as string),
      };

      const searchRadius = radius ? parseInt(radius as string, 10) : 5000;

      const results = await placesService.searchNearby(
        location,
        type as string,
        searchRadius,
      );

      res.json({
        success: true,
        data: { providers: results },
      });
    } catch (error) {
      console.error("Nearby search error:", error);
      res.status(500).json({
        success: false,
        message: "Error searching nearby providers",
      });
    }
  },
);

// Get provider details by place ID
router.get(
  "/provider/:placeId",
  [
    param("placeId").trim().notEmpty().withMessage("Place ID is required"),
    validate,
  ],
  async (req: Request, res: Response): Promise<void> => {
    try {
      const { placeId } = req.params;

      const provider = await placesService.getPlaceDetails(placeId);

      res.json({
        success: true,
        data: { provider },
      });
    } catch (error) {
      console.error("Provider details error:", error);
      res.status(500).json({
        success: false,
        message: "Error fetching provider details",
      });
    }
  },
);

export default router;
