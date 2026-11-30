// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

contract MicrogridMarket {
    mapping(address => int256) public balances;
    mapping(address => uint256) public boughtKwh;
    mapping(address => uint256) public soldKwh;

    address public immutable operator;

    constructor() {
        operator = msg.sender;
    }

    struct Trade {
        uint256 interval;
        address buyer;
        address seller;
        uint256 quantityKwh;   // kWh * 1e3
        uint256 pricePerKwh;   // €/kWh * 1e4
    }
    Trade[] public trades;

    event TradeSettled(
        uint256 indexed interval,
        address indexed buyer,
        address indexed seller,
        uint256 quantityKwh,
        uint256 pricePerKwh,
        int256 buyerDelta
    );

    modifier onlyOperator() {
        require(msg.sender == operator, "MicrogridMarket: not operator");
        _;
    }

    function recordTrade(
        uint256 interval,
        address buyer,
        address seller,
        uint256 quantityKwh,
        uint256 pricePerKwh
    ) public onlyOperator {
        require(buyer != seller && quantityKwh > 0, "MicrogridMarket: bad trade");
        int256 value = int256(quantityKwh * pricePerKwh);
        balances[buyer] -= value;
        balances[seller] += value;
        boughtKwh[buyer] += quantityKwh;
        soldKwh[seller] += quantityKwh;
        trades.push(Trade(interval, buyer, seller, quantityKwh, pricePerKwh));
        emit TradeSettled(interval, buyer, seller, quantityKwh, pricePerKwh, -value);
    }

    function getBalance(address participant) external view returns (int256) {
        return balances[participant];
    }

    function tradeCount() external view returns (uint256) {
        return trades.length;
    }

    function settleBatch(
        uint256[] calldata intervals,
        address[] calldata buyers,
        address[] calldata sellers,
        uint256[] calldata quantities,
        uint256[] calldata prices
    ) external onlyOperator {
        require(
            intervals.length == buyers.length &&
            buyers.length == sellers.length &&
            sellers.length == quantities.length &&
            quantities.length == prices.length,
            "MicrogridMarket: length mismatch"
        );
        for (uint256 i = 0; i < buyers.length; i++) {
            recordTrade(intervals[i], buyers[i], sellers[i], quantities[i], prices[i]);
        }
    }
}