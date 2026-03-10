import { Request, Response, NextFunction } from 'express';
import { validationResult, ValidationError } from 'express-validator';

interface FormattedError {
  field: string;
  message: string;
}

export const validate = (
  req: Request,
  res: Response,
  next: NextFunction
): void => {
  const errors = validationResult(req);

  if (!errors.isEmpty()) {
    res.status(400).json({
      success: false,
      message: 'Validation error',
      errors: errors.array().map((err: ValidationError) => ({
        field: 'path' in err ? err.path : 'unknown',
        message: err.msg,
      })) as FormattedError[],
    });
    return;
  }

  next();
};
