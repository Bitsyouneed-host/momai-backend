import axios from "axios";
import config from "../config/env";

const PLACES_API_URL = "https://maps.googleapis.com/maps/api/place";

export interface PlaceReview {
  authorName: string;
  authorPhoto?: string;
  rating: number;
  text: string;
  relativeTime: string;
  time: number;
}

export interface PlaceResult {
  placeId: string;
  name: string;
  address: string;
  phone?: string;
  website?: string;
  rating?: number;
  totalRatings?: number;
  location: {
    lat: number;
    lng: number;
  };
  types: string[];
  openNow?: boolean;
  photos?: string[];
  distance?: number;
  reviews?: PlaceReview[];
  openingHours?: string[];
}

export interface SearchOptions {
  query: string;
  location?: {
    lat: number;
    lng: number;
  };
  radius?: number; // in meters
  type?: string;
}

interface PlacesTextSearchResponse {
  results: GooglePlace[];
  status: string;
  next_page_token?: string;
}

interface PlacesNearbyResponse {
  results: GooglePlace[];
  status: string;
  next_page_token?: string;
}

interface PlaceDetailsResponse {
  result: GooglePlaceDetails;
  status: string;
}

interface GooglePlace {
  place_id: string;
  name: string;
  formatted_address: string;
  geometry: {
    location: {
      lat: number;
      lng: number;
    };
  };
  types: string[];
  rating?: number;
  user_ratings_total?: number;
  opening_hours?: {
    open_now?: boolean;
  };
  photos?: Array<{
    photo_reference: string;
  }>;
}

interface GoogleReview {
  author_name: string;
  author_url?: string;
  profile_photo_url?: string;
  rating: number;
  text: string;
  relative_time_description: string;
  time: number;
}

interface GooglePlaceDetails extends GooglePlace {
  formatted_phone_number?: string;
  international_phone_number?: string;
  website?: string;
  reviews?: GoogleReview[];
  opening_hours?: {
    open_now?: boolean;
    weekday_text?: string[];
  };
}

// Search for places by text query
export const searchPlaces = async (
  options: SearchOptions,
): Promise<PlaceResult[]> => {
  if (!config.google.placesApiKey) {
    throw new Error("Google Places API key not configured");
  }

  try {
    const params: Record<string, string> = {
      query: options.query,
      key: config.google.placesApiKey,
    };

    if (options.location) {
      params.location = `${options.location.lat},${options.location.lng}`;
    }

    if (options.radius) {
      params.radius = options.radius.toString();
    }

    if (options.type) {
      params.type = options.type;
    }

    const response = await axios.get<PlacesTextSearchResponse>(
      `${PLACES_API_URL}/textsearch/json`,
      { params },
    );

    if (
      response.data.status !== "OK" &&
      response.data.status !== "ZERO_RESULTS"
    ) {
      throw new Error(`Places API error: ${response.data.status}`);
    }

    return response.data.results.map(mapGooglePlaceToResult);
  } catch (error) {
    console.error("Places search error:", error);
    throw error;
  }
};

// Search for nearby places
export const searchNearby = async (
  location: { lat: number; lng: number },
  type: string,
  radius: number = 5000,
): Promise<PlaceResult[]> => {
  if (!config.google.placesApiKey) {
    throw new Error("Google Places API key not configured");
  }

  try {
    const params = {
      location: `${location.lat},${location.lng}`,
      radius: radius.toString(),
      type,
      key: config.google.placesApiKey,
    };

    const response = await axios.get<PlacesNearbyResponse>(
      `${PLACES_API_URL}/nearbysearch/json`,
      { params },
    );

    if (
      response.data.status !== "OK" &&
      response.data.status !== "ZERO_RESULTS"
    ) {
      throw new Error(`Places API error: ${response.data.status}`);
    }

    return response.data.results
      .map((place) => {
        const result = mapGooglePlaceToResult(place);
        // Calculate distance
        result.distance = calculateDistance(
          location.lat,
          location.lng,
          place.geometry.location.lat,
          place.geometry.location.lng,
        );
        return result;
      })
      .sort((a, b) => (a.distance || 0) - (b.distance || 0));
  } catch (error) {
    console.error("Nearby search error:", error);
    throw error;
  }
};

// Get place details including phone number and reviews
export const getPlaceDetails = async (
  placeId: string,
): Promise<PlaceResult> => {
  if (!config.google.placesApiKey) {
    throw new Error("Google Places API key not configured");
  }

  try {
    const params = {
      place_id: placeId,
      fields:
        "place_id,name,formatted_address,formatted_phone_number,international_phone_number,website,rating,user_ratings_total,geometry,types,opening_hours,photos,reviews",
      key: config.google.placesApiKey,
    };

    const response = await axios.get<PlaceDetailsResponse>(
      `${PLACES_API_URL}/details/json`,
      { params },
    );

    if (response.data.status !== "OK") {
      throw new Error(`Place details error: ${response.data.status}`);
    }

    const place = response.data.result;
    return {
      placeId: place.place_id,
      name: place.name,
      address: place.formatted_address,
      phone: place.formatted_phone_number || place.international_phone_number,
      website: place.website,
      rating: place.rating,
      totalRatings: place.user_ratings_total,
      location: {
        lat: place.geometry.location.lat,
        lng: place.geometry.location.lng,
      },
      types: place.types,
      openNow: place.opening_hours?.open_now,
      openingHours: place.opening_hours?.weekday_text,
      photos: place.photos
        ?.slice(0, 5)
        .map(
          (p) =>
            `${PLACES_API_URL}/photo?maxwidth=400&photo_reference=${p.photo_reference}&key=${config.google.placesApiKey}`,
        ),
      reviews: place.reviews?.map((r) => ({
        authorName: r.author_name,
        authorPhoto: r.profile_photo_url,
        rating: r.rating,
        text: r.text,
        relativeTime: r.relative_time_description,
        time: r.time,
      })),
    };
  } catch (error) {
    console.error("Place details error:", error);
    throw error;
  }
};

// Helper to map Google Place to our result format
const mapGooglePlaceToResult = (place: GooglePlace): PlaceResult => ({
  placeId: place.place_id,
  name: place.name,
  address: place.formatted_address,
  rating: place.rating,
  totalRatings: place.user_ratings_total,
  location: {
    lat: place.geometry.location.lat,
    lng: place.geometry.location.lng,
  },
  types: place.types,
  openNow: place.opening_hours?.open_now,
  photos: place.photos
    ?.slice(0, 1)
    .map(
      (p) =>
        `${PLACES_API_URL}/photo?maxwidth=400&photo_reference=${p.photo_reference}&key=${config.google.placesApiKey}`,
    ),
});

// Calculate distance between two points in meters
const calculateDistance = (
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number,
): number => {
  const R = 6371e3; // Earth's radius in meters
  const φ1 = (lat1 * Math.PI) / 180;
  const φ2 = (lat2 * Math.PI) / 180;
  const Δφ = ((lat2 - lat1) * Math.PI) / 180;
  const Δλ = ((lon2 - lon1) * Math.PI) / 180;

  const a =
    Math.sin(Δφ / 2) * Math.sin(Δφ / 2) +
    Math.cos(φ1) * Math.cos(φ2) * Math.sin(Δλ / 2) * Math.sin(Δλ / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));

  return Math.round(R * c);
};

// Healthcare-specific search types
export const HEALTHCARE_TYPES = {
  doctor: "doctor",
  dentist: "dentist",
  hospital: "hospital",
  pharmacy: "pharmacy",
  physiotherapist: "physiotherapist",
  veterinary_care: "veterinary_care",
  health: "health",
};
