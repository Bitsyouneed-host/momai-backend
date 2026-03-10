import express, { Request, Response } from "express";
import { body, param, query } from "express-validator";
import Provider from "../models/Provider";
import { authenticate } from "../middleware/auth";
import { validate } from "../middleware/validation";

const router = express.Router();

router.use(authenticate);

router.get(
  "/",
  [
    query("search").optional().trim(),
    query("category").optional().isMongoId(),
    query("favorite").optional().isBoolean(),
    validate,
  ],
  async (req: Request, res: Response): Promise<void> => {
    try {
      const { search, category, favorite } = req.query;

      const filter: Record<string, unknown> = { user: req.userId };

      if (search) {
        filter.$or = [
          { name: { $regex: search, $options: "i" } },
          { businessType: { $regex: search, $options: "i" } },
        ];
      }

      if (category) {
        filter.category = category;
      }

      if (favorite !== undefined) {
        filter.isFavorite = favorite === "true";
      }

      const providers = await Provider.find(filter)
        .populate("category", "name color")
        .sort({ isFavorite: -1, name: 1 });

      res.json({
        success: true,
        data: { providers },
      });
    } catch (error) {
      console.error("Get providers error:", error);
      res.status(500).json({
        success: false,
        message: "Error fetching providers",
      });
    }
  },
);

router.get(
  "/:id",
  [param("id").isMongoId().withMessage("Invalid provider ID"), validate],
  async (req: Request, res: Response): Promise<void> => {
    try {
      const provider = await Provider.findOne({
        _id: req.params.id,
        user: req.userId,
      }).populate("category", "name color");

      if (!provider) {
        res.status(404).json({
          success: false,
          message: "Provider not found",
        });
        return;
      }

      res.json({
        success: true,
        data: { provider },
      });
    } catch (error) {
      console.error("Get provider error:", error);
      res.status(500).json({
        success: false,
        message: "Error fetching provider",
      });
    }
  },
);

router.post(
  "/",
  [
    body("name").trim().notEmpty().withMessage("Provider name is required"),
    body("phone").trim().notEmpty().withMessage("Phone number is required"),
    body("businessType").optional().trim(),
    body("email").optional().isEmail().withMessage("Invalid email"),
    body("address").optional().isObject(),
    body("website").optional().trim(),
    body("notes").optional().trim(),
    body("preferredContactMethod").optional().isIn(["call", "sms", "either"]),
    body("category").optional().isMongoId(),
    body("isFavorite").optional().isBoolean(),
    validate,
  ],
  async (req: Request, res: Response): Promise<void> => {
    try {
      const {
        name,
        phone,
        businessType,
        email,
        address,
        website,
        notes,
        preferredContactMethod,
        operatingHours,
        category,
        isFavorite,
      } = req.body;

      const provider = new Provider({
        user: req.userId,
        name,
        phone,
        businessType,
        email,
        address,
        website,
        notes,
        preferredContactMethod,
        operatingHours,
        category,
        isFavorite,
      });

      await provider.save();
      await provider.populate("category", "name color");

      res.status(201).json({
        success: true,
        message: "Provider created",
        data: { provider },
      });
    } catch (error) {
      console.error("Create provider error:", error);
      res.status(500).json({
        success: false,
        message: "Error creating provider",
      });
    }
  },
);

router.put(
  "/:id",
  [
    param("id").isMongoId().withMessage("Invalid provider ID"),
    body("name")
      .optional()
      .trim()
      .notEmpty()
      .withMessage("Provider name cannot be empty"),
    body("phone")
      .optional()
      .trim()
      .notEmpty()
      .withMessage("Phone number cannot be empty"),
    body("email").optional().isEmail().withMessage("Invalid email"),
    body("preferredContactMethod").optional().isIn(["call", "sms", "either"]),
    body("category").optional().isMongoId(),
    body("isFavorite").optional().isBoolean(),
    validate,
  ],
  async (req: Request, res: Response): Promise<void> => {
    try {
      const provider = await Provider.findOne({
        _id: req.params.id,
        user: req.userId,
      });

      if (!provider) {
        res.status(404).json({
          success: false,
          message: "Provider not found",
        });
        return;
      }

      const allowedFields = [
        "name",
        "phone",
        "businessType",
        "email",
        "address",
        "website",
        "notes",
        "preferredContactMethod",
        "operatingHours",
        "category",
        "isFavorite",
      ];

      allowedFields.forEach((field) => {
        if (req.body[field] !== undefined) {
          (provider as unknown as Record<string, unknown>)[field] =
            req.body[field];
        }
      });

      await provider.save();
      await provider.populate("category", "name color");

      res.json({
        success: true,
        message: "Provider updated",
        data: { provider },
      });
    } catch (error) {
      console.error("Update provider error:", error);
      res.status(500).json({
        success: false,
        message: "Error updating provider",
      });
    }
  },
);

router.patch(
  "/:id/favorite",
  [param("id").isMongoId().withMessage("Invalid provider ID"), validate],
  async (req: Request, res: Response): Promise<void> => {
    try {
      const provider = await Provider.findOne({
        _id: req.params.id,
        user: req.userId,
      });

      if (!provider) {
        res.status(404).json({
          success: false,
          message: "Provider not found",
        });
        return;
      }

      provider.isFavorite = !provider.isFavorite;
      await provider.save();

      res.json({
        success: true,
        message: provider.isFavorite
          ? "Added to favorites"
          : "Removed from favorites",
        data: { isFavorite: provider.isFavorite },
      });
    } catch (error) {
      console.error("Toggle favorite error:", error);
      res.status(500).json({
        success: false,
        message: "Error updating favorite status",
      });
    }
  },
);

router.delete(
  "/:id",
  [param("id").isMongoId().withMessage("Invalid provider ID"), validate],
  async (req: Request, res: Response): Promise<void> => {
    try {
      const provider = await Provider.findOne({
        _id: req.params.id,
        user: req.userId,
      });

      if (!provider) {
        res.status(404).json({
          success: false,
          message: "Provider not found",
        });
        return;
      }

      await provider.deleteOne();

      res.json({
        success: true,
        message: "Provider deleted",
      });
    } catch (error) {
      console.error("Delete provider error:", error);
      res.status(500).json({
        success: false,
        message: "Error deleting provider",
      });
    }
  },
);

export default router;
