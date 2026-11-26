Feature: Checkout

  Background:
    Given I am logged in as a customer

  Scenario: Place an order
    When I enter shipping zip "33101"
    And I submit the order
    Then I see the order total

  Scenario: Apply a coupon
    Given I have an item in the cart
    When I apply coupon "SAVE10"
    Then the discount is shown

  Scenario: Register a new customer
    When I register a new customer
    Then the customer is saved

  Scenario: Subscription renewal price is calculated
    When I request the renewal price for subscription "S-55120"
    Then I see the renewal price

  Scenario: Cancel an order
    When I cancel order "O-55120"
    Then the refund is shown

  Scenario Outline: Shipping region for zip
    When I enter shipping zip "<zip>"
    Then the region is "<region>"

    Examples:
      | zip   | region |
      | 33101 | South  |
      | 98101 | West   |
