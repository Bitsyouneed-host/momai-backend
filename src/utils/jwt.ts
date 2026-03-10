import jwt, { JwtPayload, SignOptions } from "jsonwebtoken";
import config from "../config/env";

interface TokenPayload extends JwtPayload {
  userId: string;
  type?: "refresh";
}

interface Tokens {
  accessToken: string;
  refreshToken: string;
}

export const generateAccessToken = (userId: string): string => {
  return jwt.sign({ userId }, config.jwtSecret, {
    expiresIn: config.jwtExpiresIn,
  } as SignOptions);
};

export const generateRefreshToken = (userId: string): string => {
  return jwt.sign({ userId, type: "refresh" }, config.jwtSecret, {
    expiresIn: config.jwtRefreshExpiresIn,
  } as SignOptions);
};

export const verifyToken = (token: string): TokenPayload | null => {
  try {
    return jwt.verify(token, config.jwtSecret) as TokenPayload;
  } catch (error) {
    return null;
  }
};

export const generateTokens = (userId: string): Tokens => {
  return {
    accessToken: generateAccessToken(userId),
    refreshToken: generateRefreshToken(userId),
  };
};
