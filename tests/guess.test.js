import assert from "node:assert/strict";
import test from "node:test";
import { isMovieGuessCorrect } from "../dist/guess.js";

test("matches spelling and punctuation variants", () => {
  assert.equal(isMovieGuessCorrect("DIL-CHAHTA HAI", "Dil Chahta Hai"), true);
  assert.equal(isMovieGuessCorrect("Sholaaay", "Sholay"), true);
});

test("accepts a single typo or adjacent letter swap", () => {
  assert.equal(isMovieGuessCorrect("Sholai", "Sholay"), true);
  assert.equal(isMovieGuessCorrect("Jawna", "Jawan"), true);
});

test("allows a couple of mistakes in longer movie names", () => {
  assert.equal(isMovieGuessCorrect("Zindagi Na Milagi Dabara", "Zindagi Na Milegi Dobara"), true);
});

test("accepts a distinctive full word from a longer movie title", () => {
  assert.equal(isMovieGuessCorrect("Gangubai", "Gangubai Kathiawadi"), true);
  assert.equal(isMovieGuessCorrect("The", "The Avengers"), false);
});

test("rejects unrelated guesses and keeps short titles strict", () => {
  assert.equal(isMovieGuessCorrect("banana", "Lagaan"), false);
  assert.equal(isMovieGuessCorrect("Dog", "Don"), false);
  assert.equal(isMovieGuessCorrect("!!!", "Don"), false);
});
