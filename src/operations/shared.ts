import { HttpProblem } from "../lib/problem.ts";
import { NameTaken, WhiskeyNotFound } from "../store/whiskeys.ts";

export const notFound = () => new HttpProblem(404, "Not Found", "There is no such whiskey in the inventory.");
export const nameTaken = () => new HttpProblem(409, "Conflict", "Another whiskey in the inventory already has that name.");

/** Translate what the store reports into the responses the contract documents. */
export async function answering<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof NameTaken) throw nameTaken();
    if (error instanceof WhiskeyNotFound) throw notFound();
    throw error;
  }
}
