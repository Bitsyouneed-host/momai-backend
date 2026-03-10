import express, { Request, Response } from 'express';
import { body, param } from 'express-validator';
import Category from '../models/Category';
import { authenticate } from '../middleware/auth';
import { validate } from '../middleware/validation';

const router = express.Router();

router.use(authenticate);

router.get('/', async (req: Request, res: Response): Promise<void> => {
  try {
    const categories = await Category.find({ user: req.userId }).sort({ name: 1 });

    res.json({
      success: true,
      data: { categories },
    });
  } catch (error) {
    console.error('Get categories error:', error);
    res.status(500).json({
      success: false,
      message: 'Error fetching categories',
    });
  }
});

router.get(
  '/:id',
  [param('id').isMongoId().withMessage('Invalid category ID'), validate],
  async (req: Request, res: Response): Promise<void> => {
    try {
      const category = await Category.findOne({
        _id: req.params.id,
        user: req.userId,
      });

      if (!category) {
        res.status(404).json({
          success: false,
          message: 'Category not found',
        });
        return;
      }

      res.json({
        success: true,
        data: { category },
      });
    } catch (error) {
      console.error('Get category error:', error);
      res.status(500).json({
        success: false,
        message: 'Error fetching category',
      });
    }
  }
);

router.post(
  '/',
  [
    body('name').trim().notEmpty().withMessage('Category name is required'),
    body('color')
      .optional()
      .matches(/^#([A-Fa-f0-9]{6}|[A-Fa-f0-9]{3})$/)
      .withMessage('Invalid color format'),
    body('icon').optional().trim(),
    validate,
  ],
  async (req: Request, res: Response): Promise<void> => {
    try {
      const { name, color, icon } = req.body;

      const existing = await Category.findOne({ user: req.userId, name });
      if (existing) {
        res.status(400).json({
          success: false,
          message: 'Category with this name already exists',
        });
        return;
      }

      const category = new Category({
        user: req.userId,
        name,
        color,
        icon,
      });

      await category.save();

      res.status(201).json({
        success: true,
        message: 'Category created',
        data: { category },
      });
    } catch (error) {
      console.error('Create category error:', error);
      res.status(500).json({
        success: false,
        message: 'Error creating category',
      });
    }
  }
);

router.put(
  '/:id',
  [
    param('id').isMongoId().withMessage('Invalid category ID'),
    body('name').optional().trim().notEmpty().withMessage('Category name cannot be empty'),
    body('color')
      .optional()
      .matches(/^#([A-Fa-f0-9]{6}|[A-Fa-f0-9]{3})$/)
      .withMessage('Invalid color format'),
    body('icon').optional().trim(),
    validate,
  ],
  async (req: Request, res: Response): Promise<void> => {
    try {
      const { name, color, icon } = req.body;

      const category = await Category.findOne({
        _id: req.params.id,
        user: req.userId,
      });

      if (!category) {
        res.status(404).json({
          success: false,
          message: 'Category not found',
        });
        return;
      }

      if (name && name !== category.name) {
        const existing = await Category.findOne({ user: req.userId, name });
        if (existing) {
          res.status(400).json({
            success: false,
            message: 'Category with this name already exists',
          });
          return;
        }
      }

      if (name) category.name = name;
      if (color) category.color = color;
      if (icon) category.icon = icon;

      await category.save();

      res.json({
        success: true,
        message: 'Category updated',
        data: { category },
      });
    } catch (error) {
      console.error('Update category error:', error);
      res.status(500).json({
        success: false,
        message: 'Error updating category',
      });
    }
  }
);

router.delete(
  '/:id',
  [param('id').isMongoId().withMessage('Invalid category ID'), validate],
  async (req: Request, res: Response): Promise<void> => {
    try {
      const category = await Category.findOne({
        _id: req.params.id,
        user: req.userId,
      });

      if (!category) {
        res.status(404).json({
          success: false,
          message: 'Category not found',
        });
        return;
      }

      if (category.isDefault) {
        res.status(400).json({
          success: false,
          message: 'Cannot delete default category',
        });
        return;
      }

      await category.deleteOne();

      res.json({
        success: true,
        message: 'Category deleted',
      });
    } catch (error) {
      console.error('Delete category error:', error);
      res.status(500).json({
        success: false,
        message: 'Error deleting category',
      });
    }
  }
);

export default router;
